import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `/compact` can be the request that brings a chat's agent into the pool (after
 * eviction, a restart, or a cold session). It has to use the same build path as
 * a run so the pooled session gets the worktree and approval gate fixed there.
 */

const {
  mockChatSessionFindFirst,
  mockResolveChatModel,
  mockEnsureChatAgent,
  mockCompact,
  mockSaveCompactionMessage,
  mockMarkCompactionInProgress,
  mockClearCompactionInProgress,
} = vi.hoisted(() => ({
  mockChatSessionFindFirst: vi.fn(),
  mockResolveChatModel: vi.fn(),
  mockEnsureChatAgent: vi.fn(),
  mockCompact: vi.fn(),
  mockSaveCompactionMessage: vi.fn(),
  mockMarkCompactionInProgress: vi.fn().mockResolvedValue(undefined),
  mockClearCompactionInProgress: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/db", () => ({
  prisma: { chatSession: { findFirst: mockChatSessionFindFirst } },
}));

vi.mock("@/lib/chat/agent-run", () => ({
  ensureChatAgent: mockEnsureChatAgent,
}));

vi.mock("@/lib/pi/model-resolution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pi/model-resolution")>();
  return { ...actual, resolveChatModel: mockResolveChatModel };
});

vi.mock("@/lib/chat/compaction", () => ({
  saveCompactionMessage: mockSaveCompactionMessage,
}));

vi.mock("@/lib/pi/session-events", () => ({
  publishSessionEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/redis", () => ({
  markCompactionInProgress: mockMarkCompactionInProgress,
  clearCompactionInProgress: mockClearCompactionInProgress,
}));

import { compactChatSession } from "@/lib/chat/compact-chat";

const USER_ID = "compact-user";
const SESSION_ID = "compact-session";
const CHAT_SESSION = {
  id: SESSION_ID,
  userId: USER_ID,
  modelProvider: "anthropic",
  modelName: "claude-sonnet-4-5",
  thinkingLevel: "default",
  toolConfig: { terminal: true },
  projectId: null,
  origin: "user",
  parentSessionId: null,
  agentRole: null,
};

function compact() {
  return compactChatSession({ userId: USER_ID, sessionId: SESSION_ID });
}

describe("compactChatSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChatSessionFindFirst.mockResolvedValue(CHAT_SESSION);
    mockResolveChatModel.mockResolvedValue({ provider: "anthropic", name: "claude-sonnet-4-5" });
    mockEnsureChatAgent.mockResolvedValue({
      entry: {
        session: { compact: mockCompact },
        sessionDir: "/tmp/compact",
        modelRuntime: { dispose: vi.fn() },
      },
      existedAlready: false,
    });
    mockCompact.mockResolvedValue({ summary: "Sum", tokensBefore: 1000 });
  });

  it("gets the chat's agent through the shared run builder", async () => {
    const result = await compact();
    expect(result).toEqual({ ok: true, tokensBefore: 1000 });

    expect(mockEnsureChatAgent).toHaveBeenCalledWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
      chatSession: CHAT_SESSION,
      model: { provider: "anthropic", name: "claude-sonnet-4-5" },
    });
  });

  it("persists the summary so the chat shows it", async () => {
    await compact();
    expect(mockSaveCompactionMessage).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      summary: "Sum",
      tokensBefore: 1000,
    });
  });

  it("scrolls only the caller's own session", async () => {
    mockChatSessionFindFirst.mockResolvedValue(null);

    const result = await compact();

    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(mockChatSessionFindFirst).toHaveBeenCalledWith({
      where: { id: SESSION_ID, userId: USER_ID },
    });
    expect(mockEnsureChatAgent).not.toHaveBeenCalled();
  });

  it("rejects a chat with no resolvable model", async () => {
    mockResolveChatModel.mockResolvedValue(undefined);

    const result = await compact();

    expect(result).toMatchObject({ ok: false, code: "no-model" });
    expect(mockEnsureChatAgent).not.toHaveBeenCalled();
  });

  it("reports Pi's already-compacted error without treating it as a failure", async () => {
    mockCompact.mockRejectedValue(new Error("Already compacted"));

    const result = await compact();

    expect(result).toMatchObject({ ok: false, code: "already-compacted" });
  });

  it("reports a too-small conversation", async () => {
    mockCompact.mockRejectedValue(new Error("Nothing to compact (session too small)"));

    const result = await compact();

    expect(result).toMatchObject({ ok: false, code: "nothing-to-compact" });
  });

  it("keeps the session marked as compacting until the summary is generated", async () => {
    // Pi refuses a prompt while it compacts, so the session must read as busy
    // for as long as the summarization runs  POST /messages queues on it.
    let releaseCompact: (result: { summary: string; tokensBefore: number }) => void = () => {};
    mockCompact.mockImplementation(
      () =>
        new Promise<{ summary: string; tokensBefore: number }>((resolve) => {
          releaseCompact = resolve;
        }),
    );

    const pending = compact();
    await vi.waitFor(() => expect(mockCompact).toHaveBeenCalled());

    expect(mockMarkCompactionInProgress).toHaveBeenCalledWith(SESSION_ID);
    expect(mockClearCompactionInProgress).not.toHaveBeenCalled();

    releaseCompact({ summary: "Sum", tokensBefore: 1000 });
    await expect(pending).resolves.toEqual({ ok: true, tokensBefore: 1000 });

    // Released once the session is free again  the queued messages are
    // delivered from here on.
    expect(mockClearCompactionInProgress).toHaveBeenCalledWith(SESSION_ID);
  });

  it("releases the session when the compaction fails", async () => {
    mockCompact.mockRejectedValue(new Error("provider exploded"));

    const result = await compact();

    expect(result).toMatchObject({ ok: false, code: "failed" });
    expect(mockClearCompactionInProgress).toHaveBeenCalledWith(SESSION_ID);
  });
});
