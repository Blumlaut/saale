import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractToolMeta } from "@/lib/chat/tool-meta";
import type { SubagentCardMeta } from "@/lib/chat/subagent-meta";

/**
 * What a `subagent` call does before and after its child runs: the row it
 * creates, the guard rails on depth and concurrency, and the two shapes of
 * answer, one that waits and one that leaves the report to arrive later.
 */

const mockFindParent = vi.fn();
const mockCountRuns = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findFirst: (...args: unknown[]) => mockFindParent(...args) },
    chatRun: { count: (...args: unknown[]) => mockCountRuns(...args) },
  },
}));

const mockCreateChild = vi.fn();
vi.mock("@/lib/chat/create-session", () => ({
  createChatSessionRow: (...args: unknown[]) => mockCreateChild(...args),
}));

const mockRespondInChat = vi.fn();
vi.mock("@/lib/chat/respond-in-chat", () => ({
  ChatBusyError: class ChatBusyError extends Error {},
  respondInChat: (...args: unknown[]) => mockRespondInChat(...args),
}));

const mockDeliver = vi.fn();
const mockTrack = vi.fn();
vi.mock("@/lib/chat/subagent-report", () => ({
  deliverSubagentReport: (...args: unknown[]) => mockDeliver(...args),
  trackDetachedSubagent: (run: Promise<unknown>) => {
    mockTrack(run);
    return run;
  },
}));

import { createSubagentTools } from "@/lib/pi/tools/subagent-tools";
import { subagentNameFor } from "@/lib/chat/subagent-names";

const USER_ID = "user-1";
const SESSION_ID = "chat-parent";

const PARENT = {
  id: SESSION_ID,
  projectId: "project-1",
  modelProvider: "anthropic",
  modelName: "claude-sonnet-4-5",
  thinkingLevel: "off",
  runDepth: 0,
};

const CHILD = { id: "chat-child", title: "Check the lock order" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tool = () => createSubagentTools(USER_ID, SESSION_ID) as any;

const callExecute = (
  params: Record<string, unknown>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onUpdate?: (result: any) => void,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
) => (tool().execute as any)("call-1", params, undefined, onUpdate, {} as never);

/** The metadata block the tool appends to its result text. */
function metaOf(result: { content: Array<{ type: string; text?: string }> }) {
  const text = result.content.map((block) => block.text ?? "").join("\n");
  return extractToolMeta<SubagentCardMeta>(text);
}

describe("the subagent tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindParent.mockResolvedValue(PARENT);
    mockCountRuns.mockResolvedValue(0);
    mockCreateChild.mockResolvedValue(CHILD);
    mockRespondInChat.mockResolvedValue({ reply: "The lock is taken twice.", error: null });
    mockDeliver.mockResolvedValue(undefined);
  });

  it("starts a scout in this chat's checkout and returns its report", async () => {
    const updates: Array<{ content: Array<{ type: string; text?: string }> }> = [];
    const result = await callExecute(
      { role: "scout", task: "  Check the lock order  " },
      (update: { content: Array<{ type: string; text?: string }> }) => updates.push(update),
    );

    // The card can open the child while the call is still waiting for it.
    expect(updates).toHaveLength(1);
    const progress = extractToolMeta<SubagentCardMeta>(
      updates[0]!.content.map((block) => block.text ?? "").join("\n"),
    );
    expect(progress).toEqual(
      expect.objectContaining({
        sessionId: "chat-child",
        href: "/dashboard/coder/project-1/chat-child",
        reply: "",
      }),
    );

    expect(mockCreateChild).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        title: "Check the lock order",
        projectId: "project-1",
        parentSessionId: SESSION_ID,
        agentRole: "scout",
        runDepth: 1,
        modelProvider: "anthropic",
        modelName: "claude-sonnet-4-5",
      }),
    );
    expect(mockRespondInChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "chat-child",
        callerSessionId: SESSION_ID,
        message: "Check the lock order",
      }),
    );
    expect(metaOf(result)).toEqual({
      type: "subagent",
      role: "scout",
      roleLabel: "Scout",
      sessionId: "chat-child",
      name: subagentNameFor("chat-child"),
      title: "Check the lock order",
      href: "/dashboard/coder/project-1/chat-child",
      reply: "The lock is taken twice.",
    });
  });

  it("refuses a child that would start its own child", async () => {
    mockFindParent.mockResolvedValue({ ...PARENT, runDepth: 1 });

    await expect(callExecute({ role: "scout", task: "look" })).rejects.toThrow(
      "A subagent cannot start a subagent",
    );
    expect(mockCreateChild).not.toHaveBeenCalled();
  });

  it("refuses a launch over the concurrency cap", async () => {
    mockCountRuns.mockResolvedValue(3);

    await expect(callExecute({ role: "worker", task: "fix it" })).rejects.toThrow(
      "already has 3 subagents running",
    );
    expect(mockCreateChild).not.toHaveBeenCalled();
  });

  it("returns at once for a background child and delivers the report later", async () => {
    const result = await callExecute({
      role: "worker",
      task: "Run the tests",
      background: true,
    });

    const meta = metaOf(result);
    expect(meta).toEqual(
      expect.objectContaining({ background: true, reply: "", sessionId: "chat-child" }),
    );
    // The call returned on the launch, and the report follows on its own.
    await vi.waitFor(() => {
      expect(mockDeliver).toHaveBeenCalledWith(
        expect.objectContaining({
          parentSessionId: SESSION_ID,
          name: subagentNameFor("chat-child"),
          title: "Check the lock order",
          body: "The lock is taken twice.",
        }),
      );
    });
  });

  it("reports a background child that died instead of leaving the chat waiting", async () => {
    mockRespondInChat.mockRejectedValue(new Error("provider exploded"));

    await callExecute({ role: "scout", task: "look", background: true });

    await vi.waitFor(() => {
      expect(mockDeliver).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.stringContaining("provider exploded") }),
      );
    });
  });

  it("fails the call when the child's turn ends in an error", async () => {
    mockRespondInChat.mockResolvedValue({ reply: "", error: "rate limited" });

    await expect(callExecute({ role: "scout", task: "look" })).rejects.toThrow("rate limited");
  });
});
