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

const mockStopChatGeneration = vi.fn();
vi.mock("@/lib/chat/stop-generation", () => ({
  stopChatGeneration: (...args: unknown[]) => mockStopChatGeneration(...args),
}));

const mockReadSubagents = vi.fn();
vi.mock("@/lib/chat/subagents", () => ({
  readSubagents: (...args: unknown[]) => mockReadSubagents(...args),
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

import {
  createSubagentReadTool,
  createSubagentSendTool,
  createSubagentTools,
} from "@/lib/pi/tools/subagent-tools";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import { ChatBusyError } from "@/lib/chat/respond-in-chat";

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

const CHILD_ROW = {
  id: "chat-child",
  title: "Check the lock order",
  agentRole: "scout",
  projectId: "project-1",
};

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
    mockReadSubagents.mockResolvedValue([]);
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

  it("hands a cut-off child's report to the chat when the caller gives up", async () => {
    // A codemode script that reaches its deadline aborts the calls it made.
    const controller = new AbortController();
    let finishChild: (reply: string) => void = () => {};
    mockRespondInChat.mockReturnValue(
      new Promise((resolve) => {
        finishChild = (reply: string) => resolve({ reply, error: null });
      }),
    );

    const call = (
      tool().execute as unknown as (
        id: string,
        params: unknown,
        signal: AbortSignal | undefined,
      ) => Promise<{ content: Array<{ type: string; text?: string }> }>
    )("call-2", { role: "scout", task: "look" }, controller.signal);

    // The script hit its deadline while the child was still working.
    controller.abort();
    const result = await call;
    expect(result.content.map((block) => block.text ?? "").join("\n")).toContain(
      "The call was cut off",
    );

    finishChild("The lock is taken twice.");

    // The work was done either way, so it lands in the chat as a message.
    await vi.waitFor(() => {
      expect(mockDeliver).toHaveBeenCalledWith(
        expect.objectContaining({ parentSessionId: SESSION_ID, body: "The lock is taken twice." }),
      );
    });
  });

  it("hands a long report back whole, in the value and on the card", async () => {
    const report = "The lock is taken twice. ".repeat(200);
    mockRespondInChat.mockResolvedValue({ reply: report, error: null });

    const result = await callExecute({ role: "scout", task: "look" });

    expect(metaOf(result)?.reply).toBe(report);
  });

  it("reports the call when the child's turn ends in an error", async () => {
    mockRespondInChat.mockResolvedValue({ reply: "", error: "rate limited" });

    const result = await callExecute({ role: "scout", task: "look" });

    expect(metaOf(result)?.reply).toContain("rate limited");
    expect(result.content.map((block: { text?: string }) => block.text ?? "").join("\n")).toContain(
      "rate limited",
    );
  });

  it("keeps a partial reply when the child's turn dies partway", async () => {
    mockRespondInChat.mockResolvedValue({
      reply: "The lock is taken twice.",
      error: "Provider finish_reason: repetition",
      answered: true,
    });

    const result = await callExecute({ role: "scout", task: "look" });

    expect(metaOf(result)?.reply).toContain("Provider finish_reason: repetition");
    expect(metaOf(result)?.reply).toContain("The lock is taken twice.");
  });

  it("reports a child that settled with no answer at all", async () => {
    mockRespondInChat.mockResolvedValue({ reply: "", error: null, answered: false });

    const result = await callExecute({ role: "scout", task: "look" });

    expect(metaOf(result)?.reply).toContain("stopped without a reply");
  });

  it("delivers a failure report for a background child that settled unanswered", async () => {
    mockRespondInChat.mockResolvedValue({ reply: "", error: null, answered: false });

    await callExecute({ role: "scout", task: "look", background: true });

    await vi.waitFor(() => {
      expect(mockDeliver).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.stringContaining("stopped without a reply") }),
      );
    });
  });
});

describe("the subagent send tool", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sendTool = () => createSubagentSendTool(USER_ID, SESSION_ID) as any;

  const send = (
    params: Record<string, unknown>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    onUpdate?: (result: any) => void,
  ) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sendTool().execute as any)("call-1", params, undefined, onUpdate, {} as never) as Promise<{
      content: Array<{ type: string; text?: string }>;
      details: Record<string, unknown>;
    }>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFindParent.mockResolvedValue(CHILD_ROW);
    mockRespondInChat.mockResolvedValue({ reply: "Checked again.", error: null });
    mockDeliver.mockResolvedValue(undefined);
    mockStopChatGeneration.mockResolvedValue(false);
  });

  it("sends a follow-up to a child this chat started and keeps its meta", async () => {
    const result = await send({
      sessionId: "chat-child",
      message: "  Check the lock order downstream  ",
    });

    expect(mockFindParent).toHaveBeenCalledWith({
      where: {
        id: "chat-child",
        parentSessionId: SESSION_ID,
        userId: USER_ID,
        deletingAt: null,
      },
      select: { id: true, title: true, agentRole: true, projectId: true },
    });
    expect(mockRespondInChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "chat-child",
        callerSessionId: SESSION_ID,
        message: "Check the lock order downstream",
        allowSubagent: true,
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
      reply: "Checked again.",
      followUp: true,
    });
  });

  it("refuses a chat this chat did not start", async () => {
    mockFindParent.mockResolvedValue(null);

    await expect(send({ sessionId: "chat-other", message: "hi" })).rejects.toThrow(
      "started no subagent with that id",
    );
    expect(mockRespondInChat).not.toHaveBeenCalled();
  });

  it("refuses an empty message before touching a child", async () => {
    await expect(send({ sessionId: "chat-child", message: "   " })).rejects.toThrow(
      "The message is empty",
    );
    expect(mockFindParent).not.toHaveBeenCalled();
  });

  it("stops the child's running turn first when asked to interrupt", async () => {
    mockFindParent.mockResolvedValueOnce(PARENT).mockResolvedValueOnce(CHILD_ROW);
    let failLaunch: (err: Error) => void = () => {};
    mockRespondInChat
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failLaunch = reject;
          }),
      )
      .mockResolvedValueOnce({ reply: "Checked again.", error: null });
    mockStopChatGeneration.mockImplementationOnce(async () => {
      failLaunch(new Error("Chat failed to respond"));
      return true;
    });

    const launched = callExecute({ role: "scout", task: "Check the lock order" }).catch(
      (err: unknown) => err,
    );
    await vi.waitFor(() => expect(mockRespondInChat).toHaveBeenCalledTimes(1));

    const result = await send({
      sessionId: "chat-child",
      message: "Check the locks again",
      interrupt: true,
    });

    expect(mockStopChatGeneration).toHaveBeenCalledWith(USER_ID, "chat-child");
    expect(metaOf(result)).toEqual(
      expect.objectContaining({ followUp: true, reply: "Checked again." }),
    );
    expect(mockRespondInChat).toHaveBeenCalledTimes(2);
    await launched;
  });

  it("waits out the interrupted turn's release before sending", async () => {
    mockRespondInChat
      .mockRejectedValueOnce(new ChatBusyError('Chat "Check the lock order" is busy'))
      .mockResolvedValueOnce({ reply: "Checked again.", error: null });

    const result = await send({
      sessionId: "chat-child",
      message: "Check the locks again",
      interrupt: true,
    });

    expect(metaOf(result)).toEqual(expect.objectContaining({ reply: "Checked again." }));
    expect(mockRespondInChat).toHaveBeenCalledTimes(2);
  });

  it("tells the model to interrupt when the child is still working", async () => {
    mockRespondInChat.mockRejectedValue(new ChatBusyError('Chat "Check the lock order" is busy'));

    await expect(send({ sessionId: "chat-child", message: "hi" })).rejects.toThrow(
      /still working on its previous turn.*interrupt: true/,
    );
  });

  it("returns at once for a background follow-up and delivers the report later", async () => {
    const result = await send({
      sessionId: "chat-child",
      message: "Run the tests too",
      background: true,
    });

    expect(metaOf(result)).toEqual(
      expect.objectContaining({
        background: true,
        followUp: true,
        reply: "",
        sessionId: "chat-child",
      }),
    );
    await vi.waitFor(() => {
      expect(mockDeliver).toHaveBeenCalledWith(
        expect.objectContaining({
          parentSessionId: SESSION_ID,
          name: subagentNameFor("chat-child"),
          title: "Check the lock order",
          body: "Checked again.",
        }),
      );
    });
  });
});

describe("the subagent read tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadSubagents.mockResolvedValue([]);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const readTool = () => createSubagentReadTool(USER_ID, SESSION_ID) as any;

  const read = async (params: Record<string, unknown>) =>
    readTool().execute("call-1", params, undefined, undefined, {}) as Promise<{
      content?: Array<{ type: string; text?: string }>;
    }>;

  const READING = {
    id: "chat-child",
    name: subagentNameFor("chat-child"),
    title: "Check the lock order",
    role: "scout",
    roleLabel: "Scout",
    status: "idle" as const,
    activeToolName: null,
    messageCount: 4,
    lastActivityAt: "2026-11-29T10:00:00.000Z",
    href: "/dashboard/coder/project-1/chat-child",
    reply: "The lock is taken twice.",
  };

  it("lists this chat's subagents with the answer each last gave", async () => {
    mockReadSubagents.mockResolvedValue([READING]);

    const result = await read({});

    expect(mockReadSubagents).toHaveBeenCalledWith(USER_ID, SESSION_ID, {});
    const text = (result.content ?? []).map((block) => block.text ?? "").join("\n");
    expect(text).toContain("Check the lock order");
    expect(text).toContain("sessionId: chat-child");
    expect(text).toContain("The lock is taken twice.");
  });

  it("reads the one asked for, and says so when there is none", async () => {
    mockReadSubagents.mockResolvedValue([]);

    const result = await read({ sessionId: "chat-missing" });

    expect(mockReadSubagents).toHaveBeenCalledWith(USER_ID, SESSION_ID, {
      sessionId: "chat-missing",
    });
    const text = (result.content ?? []).map((block) => block.text ?? "").join("\n");
    expect(text).toContain("started no subagent with that id");
  });
});
