import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Forking a chat.
 *
 * The rows and the Pi transcript have to be cut at the same answer, or the new
 * chat shows a history its agent cannot read. These tests pin the cut, what the
 * new chat inherits, and that nothing is left behind when it cannot be created.
 */

const mockSessionFindFirst = vi.fn();
const mockMessageFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findFirst: (...args: unknown[]) => mockSessionFindFirst(...args) },
    chatMessage: { findMany: (...args: unknown[]) => mockMessageFindMany(...args) },
  },
}));

const mockInsert = vi.fn();
vi.mock("@/lib/chat/clone-session", () => ({
  insertClonedSession: (...args: unknown[]) => mockInsert(...args),
}));

const mockForkTranscript = vi.fn();
vi.mock("@/lib/pi/fork-transcript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pi/fork-transcript")>();
  return { ...actual, forkTranscript: (...args: unknown[]) => mockForkTranscript(...args) };
});

vi.mock("@/lib/pi/agent-pool", () => ({
  getSessionDir: (userId: string, sessionId: string) =>
    `/tmp/saale-test-uploads/pi_sessions/${userId}/${sessionId}`,
}));

const mockIsSessionActive = vi.fn();
vi.mock("@/lib/redis", () => ({
  isSessionActive: (...args: unknown[]) => mockIsSessionActive(...args),
}));

const mockRm = vi.fn();
vi.mock("node:fs/promises", () => ({ default: { rm: (...args: unknown[]) => mockRm(...args) } }));

import { ForkPointMissingError } from "@/lib/pi/fork-transcript";
import { ForkRefusedError, forkChatSession } from "@/lib/chat/fork-session";

function message(
  id: string,
  role: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    role,
    content: `text of ${id}`,
    thinking: null,
    toolCalls: null,
    errorMessage: null,
    parentMessageId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    stats: null,
    attachments: [],
    ...overrides,
  };
}

/** A chat's rows: ALPHA answered by a1, BETA answered by a2. */
function conversation(): Record<string, unknown>[] {
  return [
    message("u1", "user"),
    message("a1", "assistant"),
    message("u2", "user"),
    message("a2", "assistant"),
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSessionFindFirst.mockResolvedValue({
    title: "Trip planning",
    temporary: false,
    modelProvider: "anthropic",
    modelName: "claude-sonnet-4-5",
    thinkingLevel: "high",
    toolConfig: { email: true },
    projectId: null,
    parentSessionId: null,
  });
  mockMessageFindMany.mockResolvedValue(conversation());
  mockForkTranscript.mockResolvedValue(
    "/tmp/saale-test-uploads/pi_sessions/user-1/new/session.jsonl",
  );
  mockInsert.mockResolvedValue({ id: "new-session" });
  mockRm.mockResolvedValue(undefined);
  mockIsSessionActive.mockResolvedValue(false);
});

describe("forkChatSession", () => {
  it("copies the conversation up to the answer it was given", async () => {
    const forked = await forkChatSession({
      userId: "user-1",
      sessionId: "session-1",
      messageId: "a1",
    });

    const inserted = mockInsert.mock.calls[0]![0] as {
      messages: Array<{ role: string }>;
      title: string;
      titleSource: string;
      modelProvider: string;
      thinkingLevel: string;
      toolConfig: unknown;
      lastSummarizedAt: Date;
    };
    expect(inserted.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(inserted.title).toBe("Trip planning");
    // a fork keeps the chat's name, so the title job leaves it alone
    expect(inserted.titleSource).toBe("user");
    expect(inserted.modelProvider).toBe("anthropic");
    expect(inserted.thinkingLevel).toBe("high");
    expect(inserted.toolConfig).toEqual({ email: true });
    // the shared history is not read by memory extraction a second time
    expect(inserted.lastSummarizedAt).toEqual(new Date("2026-01-01T00:00:00.000Z"));
    expect(forked.href).toBe(`/dashboard/chat/${forked.id}`);
  });

  it("writes the transcript into the new chat's own directory", async () => {
    await forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" });

    const fork = mockForkTranscript.mock.calls[0]![0] as {
      sourceDir: string;
      targetDir: string;
      turns: Array<{ content: string; toolCallIds: string[] }>;
      forkIndex: number;
    };
    const inserted = mockInsert.mock.calls[0]![0] as { id: string };
    expect(fork.sourceDir).toBe("/tmp/saale-test-uploads/pi_sessions/user-1/session-1");
    expect(fork.targetDir).toBe(`/tmp/saale-test-uploads/pi_sessions/user-1/${inserted.id}`);
    // the fork ends on ALPHA's answer, the only turn kept
    expect(fork.turns).toEqual([{ content: "text of a1", toolCallIds: [] }]);
    expect(fork.forkIndex).toBe(0);
  });

  it("matches turns on the tool calls they made", async () => {
    mockMessageFindMany.mockResolvedValue([
      message("u1", "user"),
      message("a1", "assistant", {
        toolCalls: JSON.stringify([{ id: "call-1", name: "read", args: {} }]),
      }),
    ]);

    await forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" });

    const fork = mockForkTranscript.mock.calls[0]![0] as {
      turns: Array<{ toolCallIds: string[] }>;
    };
    expect(fork.turns[0]!.toolCallIds).toEqual(["call-1"]);
  });

  it("leaves queued prompts behind and scopes the rows to the owner", async () => {
    await forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" });

    expect(mockSessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "session-1", userId: "user-1" } }),
    );
    expect(mockMessageFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { sessionId: "session-1", queuedAt: null } }),
    );
  });

  it("keeps a project's chat in its project", async () => {
    mockSessionFindFirst.mockResolvedValue({
      title: "Fix the build",
      temporary: false,
      modelProvider: null,
      modelName: null,
      thinkingLevel: "off",
      toolConfig: null,
      projectId: "project-1",
      parentSessionId: null,
    });

    const forked = await forkChatSession({
      userId: "user-1",
      sessionId: "session-1",
      messageId: "a1",
    });

    expect(forked.href).toBe(`/dashboard/coder/project-1/${forked.id}`);
  });

  it("hands a message's attachments to the new chat", async () => {
    mockMessageFindMany.mockResolvedValue([
      message("u1", "user", {
        attachments: [
          {
            fileName: "plan.png",
            mimeType: "image/png",
            size: 1234,
            width: 10,
            height: 20,
            storagePath: "images/abc.webp",
          },
        ],
      }),
      message("a1", "assistant"),
    ]);

    await forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" });

    const inserted = mockInsert.mock.calls[0]![0] as {
      messages: Array<{ attachments: Array<{ storagePath: string }> }>;
    };
    expect(inserted.messages[0]!.attachments[0]!.storagePath).toBe("images/abc.webp");
  });

  it("refuses a message the assistant did not write", async () => {
    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "u1" }),
    ).rejects.toMatchObject({ reason: "not-an-answer" });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("refuses when the chat is not the caller's", async () => {
    mockSessionFindFirst.mockResolvedValue(null);

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toBeInstanceOf(ForkRefusedError);
  });

  it("refuses a subagent's chat", async () => {
    mockSessionFindFirst.mockResolvedValue({
      title: "Scout the repo",
      temporary: false,
      modelProvider: null,
      modelName: null,
      thinkingLevel: "off",
      toolConfig: null,
      projectId: "project-1",
      parentSessionId: "parent-session",
    });

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toMatchObject({ reason: "subagent-chat" });
    expect(mockForkTranscript).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("refuses while a response is being generated", async () => {
    mockIsSessionActive.mockResolvedValue(true);

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toMatchObject({ reason: "chat-busy" });
    expect(mockForkTranscript).not.toHaveBeenCalled();
  });

  it("asks whether the chat is the caller's before anything else", async () => {
    mockSessionFindFirst.mockResolvedValue(null);
    mockIsSessionActive.mockResolvedValue(true);

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toMatchObject({ reason: "chat-not-found" });
    // another user's chat must not report whether it is busy
    expect(mockIsSessionActive).not.toHaveBeenCalled();
  });

  it("refuses a chat with no transcript on disk", async () => {
    mockForkTranscript.mockResolvedValue(null);

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toMatchObject({ reason: "no-transcript" });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("refuses when the transcript holds no entry for that answer", async () => {
    mockForkTranscript.mockRejectedValue(new ForkPointMissingError("no entry"));

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toMatchObject({ reason: "fork-point-missing" });
  });

  it("removes the transcript it wrote when the chat cannot be created", async () => {
    mockInsert.mockRejectedValue(new Error("db down"));

    await expect(
      forkChatSession({ userId: "user-1", sessionId: "session-1", messageId: "a1" }),
    ).rejects.toThrow("db down");

    const inserted = mockInsert.mock.calls[0]![0] as { id: string };
    expect(mockRm).toHaveBeenCalledWith(
      `/tmp/saale-test-uploads/pi_sessions/user-1/${inserted.id}`,
      { recursive: true, force: true },
    );
  });
});
