import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/**
 * The seen route is what lets a finished reply skip the push on every device:
 * the open chat reports itself, and the timestamp is keyed by the user.
 */

const {
  mockRequireChatSessionOwner,
  mockGetSession,
  mockResolveChatAccess,
  mockMarkChatSeen,
  mockMarkSessionSeen,
} = vi.hoisted(() => ({
  mockRequireChatSessionOwner: vi.fn(),
  mockGetSession: vi.fn(),
  mockResolveChatAccess: vi.fn(),
  mockMarkChatSeen: vi.fn(),
  mockMarkSessionSeen: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireChatSessionOwner: mockRequireChatSessionOwner,
  getSession: mockGetSession,
}));
vi.mock("@/lib/redis", () => ({ markChatSeen: mockMarkChatSeen }));
vi.mock("@/lib/cowork/seen", () => ({ markSessionSeen: mockMarkSessionSeen }));
vi.mock("@/lib/cowork/access", () => ({ resolveChatAccess: mockResolveChatAccess }));

import { POST } from "@/app/api/chat/sessions/[sessionId]/seen/route";

const USER_ID = "seen-route-user";
const SESSION_ID = "seen-route-session";

function seen() {
  return POST(new NextRequest("http://localhost/api/chat/sessions/x/seen", { method: "POST" }), {
    params: Promise.resolve({ sessionId: SESSION_ID }),
  });
}

describe("POST /api/chat/sessions/:sessionId/seen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      session: { id: SESSION_ID, userId: USER_ID },
    });
    mockMarkChatSeen.mockResolvedValue(undefined);
    mockMarkSessionSeen.mockResolvedValue(undefined);
    mockGetSession.mockResolvedValue({ user: { id: "member-1" } });
    mockResolveChatAccess.mockResolvedValue(null);
  });

  it("records the chat as seen for its owner", async () => {
    const response = await seen();

    expect(mockRequireChatSessionOwner).toHaveBeenCalledWith(SESSION_ID);
    // The push suppression is keyed by the chat's owner.
    expect(mockMarkChatSeen).toHaveBeenCalledWith(USER_ID, SESSION_ID);
    // The unread dot clears for the viewer.
    expect(mockMarkSessionSeen).toHaveBeenCalledWith(USER_ID, { id: SESSION_ID, userId: USER_ID });
    expect(response.status).toBe(204);
  });

  it("clears the dot for a member without suppressing the owner's push", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Not found" }, { status: 404 }),
    });
    mockResolveChatAccess.mockResolvedValue({
      session: { id: SESSION_ID, userId: USER_ID },
      ownerId: USER_ID,
      viewerId: "member-1",
      projectId: "p1",
      isOwner: false,
      canManage: false,
    });

    const response = await seen();

    expect(response.status).toBe(204);
    expect(mockMarkChatSeen).not.toHaveBeenCalled();
    expect(mockMarkSessionSeen).toHaveBeenCalledWith("member-1", {
      id: SESSION_ID,
      userId: USER_ID,
    });
  });

  it("records nothing for a chat the caller does not own", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Not found" }, { status: 404 }),
    });

    const response = await seen();

    expect(response.status).toBe(404);
    expect(mockMarkChatSeen).not.toHaveBeenCalled();
    expect(mockMarkSessionSeen).not.toHaveBeenCalled();
  });
});
