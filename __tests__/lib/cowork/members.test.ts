import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The member routes of a shared project.
 *
 * The owner invites by email or username and removes. A member reads the list
 * and leaves. The tests run the real cowork access module over a mocked prisma,
 * so the status codes the routes answer with are the ones the lib raises.
 */

const {
  mockRequireSession,
  mockProjectFindFirst,
  mockProjectFindUnique,
  mockMemberCreate,
  mockMemberDeleteMany,
  mockUserFindFirst,
  mockUserFindUnique,
  mockNotifyUser,
  mockToolConfigState,
} = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockProjectFindFirst: vi.fn(),
  mockProjectFindUnique: vi.fn(),
  mockMemberCreate: vi.fn(),
  mockMemberDeleteMany: vi.fn(),
  mockUserFindFirst: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockNotifyUser: vi.fn(),
  mockToolConfigState: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireSession: mockRequireSession,
  requireChatSessionOwner: vi.fn(),
}));
vi.mock("@/lib/chat/access", () => ({ requireChatSessionAccess: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    coderProject: { findFirst: mockProjectFindFirst, findUnique: mockProjectFindUnique },
    coderProjectMember: { create: mockMemberCreate, deleteMany: mockMemberDeleteMany },
    user: { findFirst: mockUserFindFirst, findUnique: mockUserFindUnique },
  },
}));
vi.mock("@/lib/notifications/notify", () => ({ notifyUser: mockNotifyUser }));
vi.mock("@/lib/chat/tool-config", () => ({ loadChatToolConfigState: mockToolConfigState }));

import { DELETE } from "@/app/api/coder/projects/[projectId]/members/[userId]/route";
import { GET, POST } from "@/app/api/coder/projects/[projectId]/members/route";

const OWNER = "owner-1";
const MEMBER = "member-1";
const PROJECT = "p1";

/** A request as the browser sends it. */
function request(method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/coder/projects/${PROJECT}/members`, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
}

/** Run a route as a signed-in account. */
function signedIn(userId: string): void {
  mockRequireSession.mockResolvedValue({ ok: true, user: { id: userId } });
}

async function json(response: Response | undefined): Promise<Record<string, unknown>> {
  return (await response?.json()) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockMemberDeleteMany.mockResolvedValue({ count: 1 });
  mockUserFindUnique.mockResolvedValue({ name: "Ada Lovelace", username: "ada" });
  mockToolConfigState.mockResolvedValue({ effective: {} });
});

describe("GET members", () => {
  it("names the owner, the members and the tools the project starts with", async () => {
    signedIn(OWNER);
    mockProjectFindFirst.mockResolvedValue({ id: PROJECT, userId: OWNER });
    mockProjectFindUnique.mockResolvedValue({
      userId: OWNER,
      user: { id: OWNER, name: "Ada Lovelace", username: "ada", image: null },
      members: [{ user: { id: MEMBER, name: "Grace", username: "grace", image: null } }],
    });
    mockToolConfigState.mockResolvedValue({ effective: { terminal: false } });

    const response = await GET(request("GET"), {
      params: Promise.resolve({ projectId: PROJECT }),
    });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body.owner).toEqual({
      id: OWNER,
      name: "Ada Lovelace",
      username: "ada",
      image: null,
    });
    expect(body.members).toEqual([{ id: MEMBER, name: "Grace", username: "grace", image: null }]);
    const keys = (body.toolCategories as Array<{ key: string }>).map((entry) => entry.key);
    expect(keys).not.toContain("terminal");
    expect(keys).toContain("email");
  });

  it("lists the project's tools from the owner's settings for a member too", async () => {
    signedIn(MEMBER);
    mockProjectFindFirst.mockResolvedValue({ id: PROJECT, userId: OWNER });
    mockProjectFindUnique.mockResolvedValue({
      userId: OWNER,
      user: { id: OWNER, name: "Ada Lovelace", username: "ada", image: null },
      members: [{ user: { id: MEMBER, name: "Grace", username: "grace", image: null } }],
    });

    await GET(request("GET"), { params: Promise.resolve({ projectId: PROJECT }) });

    // The invite warning describes the project's chats, which run as the owner.
    expect(mockToolConfigState).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ projectId: PROJECT }),
    );
  });

  it("answers 404 for a project the viewer has no business with", async () => {
    signedIn("stranger");
    mockProjectFindFirst.mockResolvedValue(null);

    const response = await GET(request("GET"), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(404);
  });
});

describe("POST members", () => {
  beforeEach(() => {
    signedIn(OWNER);
  });

  it("adds an account by username and answers 201", async () => {
    mockProjectFindFirst.mockResolvedValue({ id: PROJECT, userId: OWNER, name: "Shared" });
    mockUserFindFirst.mockResolvedValue({
      id: MEMBER,
      name: "Grace",
      username: "grace",
      image: null,
    });
    mockMemberCreate.mockResolvedValue({ id: "m1" });

    const response = await POST(request("POST", { identifier: "grace" }), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({
      member: { id: MEMBER, name: "Grace", username: "grace", image: null },
    });
    expect(mockMemberCreate).toHaveBeenCalledWith({
      data: { projectId: PROJECT, userId: MEMBER },
    });
    expect(mockNotifyUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: MEMBER, category: "collab" }),
    );
  });

  it("answers 404 when no account matches the identifier", async () => {
    mockProjectFindFirst.mockResolvedValue({ id: PROJECT, userId: OWNER, name: "Shared" });
    mockUserFindFirst.mockResolvedValue(null);

    const response = await POST(request("POST", { identifier: "nobody@example.com" }), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({ error: "No account found" });
    expect(mockMemberCreate).not.toHaveBeenCalled();
  });

  it("answers 409 when the account is already a member", async () => {
    mockProjectFindFirst.mockResolvedValue({ id: PROJECT, userId: OWNER, name: "Shared" });
    mockUserFindFirst.mockResolvedValue({
      id: MEMBER,
      name: "Grace",
      username: "grace",
      image: null,
    });
    mockMemberCreate.mockRejectedValue({ code: "P2002" });

    const response = await POST(request("POST", { identifier: "grace" }), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(409);
    expect(mockNotifyUser).not.toHaveBeenCalled();
  });

  it("refuses an invite from a member who does not own the project", async () => {
    signedIn(MEMBER);
    // The owner-scoped lookup is what the lib invites through.
    mockProjectFindFirst.mockResolvedValue(null);

    const response = await POST(request("POST", { identifier: "grace" }), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(404);
    expect(mockUserFindFirst).not.toHaveBeenCalled();
  });

  it("answers 400 for a body without an identifier", async () => {
    const response = await POST(request("POST", {}), {
      params: Promise.resolve({ projectId: PROJECT }),
    });

    expect(response.status).toBe(400);
  });
});

describe("DELETE members", () => {
  function remove(actorId: string, memberId: string) {
    signedIn(actorId);
    return DELETE(request("DELETE"), {
      params: Promise.resolve({ projectId: PROJECT, userId: memberId }),
    });
  }

  it("lets the owner remove a member", async () => {
    mockProjectFindUnique.mockResolvedValue({ id: PROJECT, userId: OWNER });

    const response = await remove(OWNER, MEMBER);

    expect(response.status).toBe(204);
    expect(mockMemberDeleteMany).toHaveBeenCalledWith({
      where: { projectId: PROJECT, userId: MEMBER },
    });
  });

  it("lets a member leave the project", async () => {
    mockProjectFindUnique.mockResolvedValue({ id: PROJECT, userId: OWNER });

    const response = await remove(MEMBER, MEMBER);

    expect(response.status).toBe(204);
  });

  it("refuses a member removing somebody else", async () => {
    mockProjectFindUnique.mockResolvedValue({ id: PROJECT, userId: OWNER });

    const response = await remove(MEMBER, "member-2");

    expect(response.status).toBe(403);
    expect(mockMemberDeleteMany).not.toHaveBeenCalled();
  });

  it("refuses removing the owner", async () => {
    mockProjectFindUnique.mockResolvedValue({ id: PROJECT, userId: OWNER });

    const response = await remove(OWNER, OWNER);

    expect(response.status).toBe(400);
    expect(mockMemberDeleteMany).not.toHaveBeenCalled();
  });

  it("answers 404 for someone who is not a member", async () => {
    mockProjectFindUnique.mockResolvedValue({ id: PROJECT, userId: OWNER });
    mockMemberDeleteMany.mockResolvedValue({ count: 0 });

    const response = await remove(OWNER, "member-2");

    expect(response.status).toBe(404);
  });
});
