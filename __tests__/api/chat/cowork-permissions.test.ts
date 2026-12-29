import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/**
 * A project member sees the shared chat and may work in it, while owner-only
 * settings and private fields stay out of reach.
 */

const mocks = vi.hoisted(() => ({
  requireChatSessionOwner: vi.fn(),
  getSession: vi.fn(),
  resolveChatAccess: vi.fn(),
  loadToolConfig: vi.fn(),
  update: vi.fn(),
  syncPooled: vi.fn(),
  pinFindFirst: vi.fn(),
  pinUpsert: vi.fn(),
  pinDeleteMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireChatSessionOwner: mocks.requireChatSessionOwner,
  getSession: mocks.getSession,
  requireSession: vi.fn(),
}));
vi.mock("@/lib/cowork/access", () => ({ resolveChatAccess: mocks.resolveChatAccess }));
vi.mock("@/lib/chat/tool-config", () => ({ loadChatToolConfigState: mocks.loadToolConfig }));
vi.mock("@/lib/pi/sync-pooled-session", () => ({ syncPooledAgentSession: mocks.syncPooled }));
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { update: mocks.update },
    chatSessionPin: {
      findFirst: mocks.pinFindFirst,
      upsert: mocks.pinUpsert,
      deleteMany: mocks.pinDeleteMany,
    },
  },
}));

import { GET, PATCH } from "@/app/api/chat/sessions/[sessionId]/route";

const OWNER = "owner-1";
const MEMBER = "member-1";
const SESSION = "chat-1";

const MEMBER_SESSION = {
  id: SESSION,
  userId: OWNER,
  createdById: OWNER,
  title: "Shared plan",
  titleSource: "user",
  temporary: false,
  pinned: false,
  modelProvider: "openai",
  modelName: "gpt-6",
  thinkingLevel: "medium",
  toolConfig: null,
  projectId: "p1",
  shared: true,
  shareToken: "secret-token",
  shareAccess: "public",
  sourceShareToken: "source-token",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  lastActivityAt: new Date("2026-01-01T00:00:00.000Z"),
  lastSeenAt: null,
};

function asMember() {
  mocks.requireChatSessionOwner.mockResolvedValue({
    ok: false,
    response: NextResponse.json({ error: "Not found" }, { status: 404 }),
  });
  mocks.getSession.mockResolvedValue({ user: { id: MEMBER } });
  mocks.resolveChatAccess.mockResolvedValue({
    session: MEMBER_SESSION,
    ownerId: OWNER,
    viewerId: MEMBER,
    projectId: "p1",
    isOwner: false,
    canManage: false,
  });
}

function patch(body: Record<string, unknown>) {
  return PATCH(
    new NextRequest(`http://localhost/api/chat/sessions/${SESSION}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ sessionId: SESSION }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadToolConfig.mockResolvedValue({
    effective: {},
    base: {},
    overrides: {},
  });
  mocks.pinFindFirst.mockResolvedValue(null);
  mocks.pinUpsert.mockResolvedValue({});
  mocks.pinDeleteMany.mockResolvedValue({ count: 1 });
  mocks.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...MEMBER_SESSION,
    ...data,
  }));
  asMember();
});

describe("GET session as a member", () => {
  it("keeps share tokens and account ids out of the response", async () => {
    const response = await GET(new NextRequest(`http://localhost/api/chat/sessions/${SESSION}`), {
      params: Promise.resolve({ sessionId: SESSION }),
    });
    const body = (await response.json()) as { session: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.session).toMatchObject({
      id: SESSION,
      title: "Shared plan",
      isOwner: false,
      canManage: false,
      fileTarget: "project:p1",
    });
    expect(body.session).not.toHaveProperty("shareToken");
    expect(body.session).not.toHaveProperty("shareAccess");
    expect(body.session).not.toHaveProperty("userId");
    expect(body.session).not.toHaveProperty("createdById");
  });
});

describe("PATCH session as a member", () => {
  it("refuses renaming someone else's chat", async () => {
    expect((await patch({ title: "Renamed" })).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("lets a member pin someone else's chat in their own list", async () => {
    const response = await patch({ pinned: true });

    expect(response.status).toBe(200);
    expect(mocks.pinUpsert).toHaveBeenCalledWith({
      where: { sessionId_userId: { sessionId: SESSION, userId: MEMBER } },
      create: expect.objectContaining({ sessionId: SESSION, userId: MEMBER }),
      update: {},
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ session: { pinned: true } });
  });

  it("refuses changing the owner's tool switches and temporary mode", async () => {
    expect((await patch({ toolConfig: { email: true } })).status).toBe(403);
    expect((await patch({ temporary: true })).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("allows changing the model and thinking level", async () => {
    const response = await patch({ modelProvider: "anthropic", modelName: "claude-sonnet-4-5" });

    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SESSION, userId: OWNER },
        data: expect.objectContaining({
          modelProvider: "anthropic",
          modelName: "claude-sonnet-4-5",
        }),
      }),
    );
  });
});
