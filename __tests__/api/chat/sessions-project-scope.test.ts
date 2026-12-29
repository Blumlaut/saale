import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Coder chats share the chat table, so the chat list has to keep them out.
 *
 * Without `?projectId=` the list must be exactly what it was before coder
 * chats existed (`projectId: null`), and with it the project's chats. Creating
 * one checks the project against the user: a guessed id must not attach a chat
 * to someone else's repo.
 */

const {
  mockRequireSession,
  mockFindMany,
  mockCount,
  mockCreate,
  mockGetActiveSessions,
  mockResolveProjectAccess,
  mockParticipantsBySession,
  mockUnreadSessionIds,
  mockPinFindMany,
} = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockFindMany: vi.fn(),
  mockCount: vi.fn(async () => 0),
  mockCreate: vi.fn(),
  mockGetActiveSessions: vi.fn(),
  mockResolveProjectAccess: vi.fn(),
  mockParticipantsBySession: vi.fn(),
  mockUnreadSessionIds: vi.fn(),
  mockPinFindMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireSession: mockRequireSession }));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findMany: mockFindMany, count: mockCount, create: mockCreate },
    chatSessionPin: { findMany: mockPinFindMany },
    // A coder chat's tool config comes from the user's coder defaults, with the
    // categories its project chose on top.
    appSettings: { findUnique: vi.fn(async () => ({ coderToolConfig: null })) },
    coderProject: { findFirst: vi.fn(async () => null) },
  },
}));

vi.mock("@/lib/redis", () => ({ getActiveSessions: mockGetActiveSessions }));

vi.mock("@/lib/cowork/access", () => ({
  resolveProjectAccess: mockResolveProjectAccess,
}));

vi.mock("@/lib/cowork/participants", () => ({
  participantsBySession: mockParticipantsBySession,
}));

vi.mock("@/lib/cowork/seen", () => ({
  unreadSessionIds: mockUnreadSessionIds,
}));

import { GET, POST } from "@/app/api/chat/sessions/route";

const USER = "user-1";
const NOW = new Date("2026-01-01T00:00:00.000Z");

const STORED_ROW = {
  id: "chat-1",
  userId: USER,
  createdById: null,
  title: "Normal chat",
  temporary: false,
  messageCount: 2,
  origin: "user",
  deletingAt: null,
  coderWorktree: null,
  createdAt: NOW,
  updatedAt: NOW,
  lastActivityAt: NOW,
  lastSeenAt: NOW,
  _count: { scriptWatchers: 0 },
};

const PROJECT = {
  id: "project-1",
  name: "Saale Web",
  slug: "saale-web",
  repoPath: "projects/saale-web",
  defaultBranch: "main",
  originUrl: null,
  kind: "code" as const,
  chatMode: "worktree" as const,
};

const PROJECT_ACCESS = { project: PROJECT, ownerId: USER, isOwner: true };

function listRequest(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/chat/sessions${query}`);
}

function postRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/chat/sessions", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ ok: true, user: { id: USER, email: "ada@example.com" } });
  mockFindMany.mockResolvedValue([STORED_ROW]);
  mockGetActiveSessions.mockResolvedValue(new Set<string>());
  mockResolveProjectAccess.mockResolvedValue(null);
  mockParticipantsBySession.mockResolvedValue(new Map());
  mockPinFindMany.mockResolvedValue([]);
  mockUnreadSessionIds.mockImplementation(
    async (
      _viewerId: string,
      sessions: Array<{ id: string; lastActivityAt: Date; lastSeenAt: Date | null }>,
    ) =>
      new Set(
        sessions
          .filter((s) => s.lastSeenAt === null || s.lastActivityAt > s.lastSeenAt)
          .map((s) => s.id),
      ),
  );
  mockCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...STORED_ROW, ...data }),
  );
});

describe("GET /api/chat/sessions", () => {
  it("lists only normal chats when no project is given", async () => {
    const res = await GET(listRequest());

    expect(res.status).toBe(200);
    const args = mockFindMany.mock.calls[0]![0] as { where: Record<string, unknown> };
    // A subagent is listed under the chat that started it, and the archive is
    // behind its own fold.
    expect(args.where).toEqual({
      userId: USER,
      projectId: null,
      parentSessionId: null,
      archivedAt: null,
      origin: { not: "triage" },
    });
    const body = (await res.json()) as { sessions: Array<{ id: string; isGenerating: boolean }> };
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]?.id).toBe("chat-1");
    expect(body.sessions[0]?.isGenerating).toBe(false);
  });

  it("lists one project's coder chats when a project is given", async () => {
    mockResolveProjectAccess.mockResolvedValue(PROJECT_ACCESS);
    const res = await GET(listRequest("?projectId=project-1"));

    expect(res.status).toBe(200);
    expect(mockResolveProjectAccess).toHaveBeenCalledWith(USER, "project-1");
    const args = mockFindMany.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({
      projectId: "project-1",
      parentSessionId: null,
      archivedAt: null,
      origin: { not: "triage" },
    });
  });

  it("names the project and each chat's branch in a project's list", async () => {
    mockResolveProjectAccess.mockResolvedValue(PROJECT_ACCESS);
    mockFindMany.mockResolvedValue([
      { ...STORED_ROW, origin: "watcher", coderWorktree: { branch: "wt/chat-1" } },
    ]);

    const res = await GET(listRequest("?projectId=project-1"));
    const body = (await res.json()) as {
      project: { name: string; slug: string; defaultBranch: string } | null;
      sessions: Array<{ origin: string; worktree: { branch: string } | null }>;
    };

    expect(body.project).toEqual({
      id: "project-1",
      name: "Saale Web",
      slug: "saale-web",
      defaultBranch: "main",
    });
    expect(body.sessions[0]?.origin).toBe("watcher");
    expect(body.sessions[0]?.worktree).toEqual({ branch: "wt/chat-1" });
  });

  it("marks a chat unread when activity landed after the last seen", async () => {
    mockFindMany.mockResolvedValue([
      // Seen before the last activity: unread.
      { ...STORED_ROW, id: "unread", lastSeenAt: new Date("2025-12-31T00:00:00.000Z") },
      // Never seen: a chat a watcher fired.
      { ...STORED_ROW, id: "never-seen", lastSeenAt: null },
      // Seen at or after the last activity: read.
      { ...STORED_ROW, id: "read" },
    ]);

    const res = await GET(listRequest());
    const body = (await res.json()) as { sessions: Array<{ id: string; unread: boolean }> };

    expect(body.sessions.map((s) => [s.id, s.unread])).toEqual([
      ["unread", true],
      ["never-seen", true],
      ["read", false],
    ]);
  });

  it("answers 404 for a project that is not this user's", async () => {
    mockResolveProjectAccess.mockResolvedValue(null);

    const res = await GET(listRequest("?projectId=someone-elses"));

    expect(res.status).toBe(404);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("has no project header to name in the chat view", async () => {
    const res = await GET(listRequest());
    const body = (await res.json()) as { project: unknown };

    expect(mockResolveProjectAccess).not.toHaveBeenCalled();
    expect(body.project).toBeNull();
  });

  it("marks a chat that is generating from the redis set", async () => {
    mockResolveProjectAccess.mockResolvedValue(PROJECT_ACCESS);
    mockGetActiveSessions.mockResolvedValue(new Set(["chat-1"]));

    const res = await GET(listRequest("?projectId=project-1"));
    const body = (await res.json()) as { sessions: Array<{ isGenerating: boolean }> };

    expect(body.sessions[0]?.isGenerating).toBe(true);
  });

  it("marks a chat the server is still removing", async () => {
    mockFindMany.mockResolvedValue([{ ...STORED_ROW, deletingAt: new Date() }]);

    const res = await GET(listRequest());
    const body = (await res.json()) as { sessions: Array<{ deleting: boolean }> };

    // The row stays in the list, greyed, until the removal finishes.
    expect(body.sessions[0]?.deleting).toBe(true);
  });

  it("returns the viewer's pin state and keeps pinned chats in their own query", async () => {
    mockPinFindMany.mockResolvedValue([{ sessionId: "chat-1" }]);
    mockFindMany.mockImplementation(async (args: { where: { id?: { notIn?: string[] } } }) =>
      args.where.id?.notIn ? [] : [STORED_ROW],
    );

    const res = await GET(listRequest());

    expect(mockPinFindMany).toHaveBeenCalledWith({
      where: {
        userId: USER,
        session: {
          userId: USER,
          projectId: null,
          parentSessionId: null,
          archivedAt: null,
          origin: { not: "triage" },
        },
      },
      select: { sessionId: true },
    });
    const pinnedArgs = mockFindMany.mock.calls[0]![0] as {
      where: { id?: { in?: string[] } };
      orderBy: unknown;
    };
    expect(pinnedArgs.where.id).toEqual({ in: ["chat-1"] });
    expect(pinnedArgs.orderBy).toEqual([{ lastActivityAt: "desc" }]);
    const body = (await res.json()) as { sessions: Array<{ pinned: boolean }> };
    expect(body.sessions[0]?.pinned).toBe(true);
  });
});

describe("POST /api/chat/sessions with a project", () => {
  it("stores the project on the new coder chat", async () => {
    mockResolveProjectAccess.mockResolvedValue(PROJECT_ACCESS);

    const res = await POST(postRequest({ title: "Fix it", projectId: "project-1" }));

    expect(res.status).toBe(200);
    expect(mockResolveProjectAccess).toHaveBeenCalledWith(USER, "project-1");
    const data = mockCreate.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.projectId).toBe("project-1");
    expect(data.userId).toBe(USER);
  });

  it("answers 404 for another user's project and creates nothing", async () => {
    mockResolveProjectAccess.mockResolvedValue(null);

    const res = await POST(postRequest({ title: "Fix it", projectId: "someone-elses" }));

    expect(res.status).toBe(404);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("refuses a member's tool overrides and temporary chat when they create a project chat", async () => {
    mockResolveProjectAccess.mockResolvedValue({
      project: PROJECT_ACCESS.project,
      ownerId: "owner-1",
      isOwner: false,
    });

    const overrides = await POST(
      postRequest({ projectId: "project-1", toolConfig: { email: true } }),
    );
    expect(overrides.status).toBe(403);
    const temporary = await POST(postRequest({ projectId: "project-1", temporary: true }));
    expect(temporary.status).toBe(403);
    expect(mockCreate).not.toHaveBeenCalled();

    const created = await POST(postRequest({ projectId: "project-1", title: "Shared work" }));
    expect(created.status).toBe(200);
    const data = mockCreate.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.userId).toBe("owner-1");
    expect(data.createdById).toBe(USER);
    expect(data.toolConfig).toBeUndefined();
  });

  it("creates a normal chat when no project is given", async () => {
    const res = await POST(postRequest({ title: "Just chatting" }));

    expect(res.status).toBe(200);
    expect(mockResolveProjectAccess).not.toHaveBeenCalled();
    const data = mockCreate.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.projectId).toBeUndefined();
  });
});
