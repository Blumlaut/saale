import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

/**
 * PATCH /api/chat/sessions/:id must reach the chat's live agent session.
 *
 * The pool holds one AgentSession per chat whose model, thinking level, tool
 * loadout and system prompt are fixed when it is built. Writing only to the
 * database left the running session on the old settings until eviction  up to
 * 30 minutes  so a user who switched models kept getting answers from the
 * previous one.
 */

const {
  mockRequireChatSessionOwner,
  mockUpdate,
  mockFindUnique,
  mockGetPooledSession,
  mockRemove,
  mockGetPoolKey,
  mockMarkRebuildPending,
  mockAppSettings,
  mockCoderProject,
  mockUser,
  mockAdminSettings,
  mockPinFindFirst,
  mockPinUpsert,
  mockPinDeleteMany,
} = vi.hoisted(() => ({
  mockRequireChatSessionOwner: vi.fn(),
  mockUpdate: vi.fn(),
  mockFindUnique: vi.fn(),
  mockGetPooledSession: vi.fn(),
  mockRemove: vi.fn(),
  mockGetPoolKey: (userId: string, sessionId: string) => `${userId}:${sessionId}`,
  mockMarkRebuildPending: vi.fn(),
  mockAppSettings: vi.fn(),
  mockCoderProject: vi.fn(),
  mockUser: vi.fn(),
  mockAdminSettings: vi.fn(),
  mockPinFindFirst: vi.fn(),
  mockPinUpsert: vi.fn(),
  mockPinDeleteMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireChatSessionOwner: mockRequireChatSessionOwner }));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { update: mockUpdate, findMany: vi.fn().mockResolvedValue([]) },
    chatSessionPin: {
      findFirst: mockPinFindFirst,
      upsert: mockPinUpsert,
      deleteMany: mockPinDeleteMany,
    },
    chatMessage: { findMany: mockFindUnique },
    appSettings: { findUnique: mockAppSettings },
    coderProject: { findFirst: mockCoderProject },
    user: { findUnique: mockUser },
    adminSettings: { findUnique: mockAdminSettings },
  },
}));

vi.mock("@/lib/pi/agent-pool", () => ({
  get: mockGetPooledSession,
  remove: mockRemove,
  getPoolKey: mockGetPoolKey,
  markRebuildPending: mockMarkRebuildPending,
  getSessionDir: (userId: string, sessionId: string) =>
    `/tmp/uploads/pi_sessions/${userId}/${sessionId}`,
}));

vi.mock("@/lib/image-attachment", () => ({
  deleteAllImages: vi.fn().mockResolvedValue(undefined),
}));

import { PATCH } from "@/app/api/chat/sessions/[sessionId]/route";

const USER_ID = "user-1";
const SESSION_ID = "chat-1";

const STORED = {
  id: SESSION_ID,
  title: "Chat",
  modelProvider: "anthropic",
  modelName: "claude-sonnet-4-5",
  thinkingLevel: "medium",
  toolConfig: { terminal: true, memory: true },
};

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    isStreaming: false,
    promptInFlight: false,
    ...overrides,
  };
}

function patch(body: Record<string, unknown>) {
  return PATCH(
    new NextRequest(`http://localhost/api/chat/sessions/${SESSION_ID}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ sessionId: SESSION_ID }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireChatSessionOwner.mockResolvedValue({ ok: true, userId: USER_ID, session: STORED });
  mockUpdate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...STORED, ...data }),
  );
  mockGetPooledSession.mockReturnValue(undefined);
  mockRemove.mockResolvedValue(undefined);
  mockAppSettings.mockResolvedValue(null);
  mockCoderProject.mockResolvedValue(null);
  mockUser.mockResolvedValue({ role: "admin" });
  mockAdminSettings.mockResolvedValue(null);
  mockPinFindFirst.mockResolvedValue(null);
  mockPinUpsert.mockResolvedValue({});
  mockPinDeleteMany.mockResolvedValue({ count: 1 });
});

describe("PATCH session  live agent session", () => {
  it("drops the pooled session when the model changes", async () => {
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    const res = await patch({ modelProvider: "openai", modelName: "gpt-6" });

    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("clears the chat's own pick back to Default and drops the pooled session", async () => {
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    const res = await patch({ modelProvider: null, modelName: null });

    expect(res.status).toBe(200);
    const data = (mockUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data.modelProvider).toBeNull();
    expect(data.modelName).toBeNull();
    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("writes nothing when the chat already follows the default", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      session: { ...STORED, modelProvider: null, modelName: null },
    });

    await patch({ modelProvider: null, modelName: null });

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("drops the pooled session when the thinking level changes", async () => {
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    await patch({ thinkingLevel: "high" });

    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("drops the pooled session when the level goes back to Pi's own", async () => {
    // "default" is a stored setting rather than a level, so the rebuild is what
    // hands Pi no opinion at all.
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    await patch({ thinkingLevel: "default" });

    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("drops the pooled session when the tool loadout changes", async () => {
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    await patch({ toolConfig: { terminal: false, memory: true } });

    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("never drops a session that is mid-run", async () => {
    // Disposal would abort the run and drop every connected client's stream, so
    // the session is marked and the eviction pass rebuilds it.
    mockGetPooledSession.mockReturnValue({ session: makeSession({ isStreaming: true }) });

    await patch({ modelProvider: "openai", modelName: "gpt-6" });

    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockMarkRebuildPending).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("leaves the pool alone for a change that touches nothing", async () => {
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    await patch({ title: "Renamed" });

    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockMarkRebuildPending).not.toHaveBeenCalled();
  });

  it("does nothing when the chat has no pooled session", async () => {
    mockGetPooledSession.mockReturnValue(undefined);

    const res = await patch({ modelProvider: "openai", modelName: "gpt-6" });

    expect(res.status).toBe(200);
    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockMarkRebuildPending).not.toHaveBeenCalled();
  });
});

describe("PATCH session  pinning", () => {
  it("stores a pin for the viewer without counting it as activity", async () => {
    const res = await patch({ pinned: true });

    expect(res.status).toBe(200);
    expect(mockPinUpsert).toHaveBeenCalledWith({
      where: { sessionId_userId: { sessionId: SESSION_ID, userId: USER_ID } },
      create: expect.objectContaining({ sessionId: SESSION_ID, userId: USER_ID }),
      update: {},
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ session: { pinned: true } });
  });

  it("clears only the viewer's pin when unpinning", async () => {
    mockPinFindFirst.mockResolvedValue({ id: "pin-1" });

    const res = await patch({ pinned: false });

    expect(res.status).toBe(200);
    expect(mockPinDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: SESSION_ID, userId: USER_ID },
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ session: { pinned: false } });
  });

  it("still stamps the activity time when the same request changes more", async () => {
    await patch({ pinned: true, title: "Renamed" });

    const data = (mockUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data.title).toBe("Renamed");
    expect(data.lastActivityAt).toBeInstanceOf(Date);
    expect(mockPinUpsert).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when the pin is already what was asked for", async () => {
    mockPinFindFirst.mockResolvedValue({ id: "pin-1" });

    await patch({ pinned: true });

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockPinUpsert).not.toHaveBeenCalled();
  });
});

describe("PATCH session  tool switches", () => {
  it("stores only the category the chat flipped", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      session: { ...STORED, toolConfig: null },
    });
    mockGetPooledSession.mockReturnValue({ session: makeSession() });

    const res = await patch({ toolConfig: { infra: false } });

    expect(res.status).toBe(200);
    const data = (mockUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    // A plain chat defaults infra on, so switching it off is an explicit override.
    expect(data.toolConfig).toEqual({ infra: false });
    expect(mockRemove).toHaveBeenCalledWith(`${USER_ID}:${SESSION_ID}`);
  });

  it("enables a category its project runs with for this chat", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      session: { ...STORED, projectId: "project-1", toolConfig: { infra: false } },
    });
    mockCoderProject.mockResolvedValue({ toolConfig: { infra: true } });

    await patch({ toolConfig: { infra: true } });

    const data = (mockUpdate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    // Matching the project's value drops the chat's override instead of pinning it.
    expect(data.toolConfig).toBe(Prisma.DbNull);
  });

  it("leaves the row alone when the chat already has that choice", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      session: { ...STORED, toolConfig: { infra: false } },
    });

    await patch({ toolConfig: { infra: false } });

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
