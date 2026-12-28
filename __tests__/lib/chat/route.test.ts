import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireSession, mockRequireChatSessionOwner } = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockRequireChatSessionOwner: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireSession: mockRequireSession,
  requireChatSessionOwner: mockRequireChatSessionOwner,
}));

import { withChatSessionOwner, withSession } from "@/lib/chat/route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withChatSessionOwner", () => {
  it("hands the owned chat and the path params to the handler", async () => {
    mockRequireChatSessionOwner.mockResolvedValue({
      ok: true,
      userId: "user-1",
      session: { id: "s1" },
    });
    const route = withChatSessionOwner<{ sessionId: string; messageId: string }>(
      async ({ params, sessionId, session, userId }) =>
        NextResponse.json({ params, sessionId, session, userId }),
    );

    const response = await route(new NextRequest("http://localhost/api/x"), {
      params: Promise.resolve({ sessionId: "s1", messageId: "m1" }),
    });

    await expect(response.json()).resolves.toEqual({
      params: { sessionId: "s1", messageId: "m1" },
      sessionId: "s1",
      session: { id: "s1" },
      userId: "user-1",
    });
  });

  it("returns the auth refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Not found" }, { status: 404 });
    mockRequireChatSessionOwner.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const route = withChatSessionOwner(handler);
    const response = await route(new NextRequest("http://localhost/api/x"), {
      params: Promise.resolve({ sessionId: "s1" }),
    });

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("withSession", () => {
  it("hands the signed-in user to the handler and keeps its answer", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
    const route = withSession(async ({ userId, params }) => NextResponse.json({ userId, params }));

    const response = await route(new NextRequest("http://localhost/api/x"));

    await expect(response.json()).resolves.toEqual({ userId: "user-1", params: {} });
  });

  it("unwraps path params for a dynamic route", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
    const route = withSession<{ id: string }>(async ({ params }) =>
      NextResponse.json({ id: params.id }),
    );

    const response = await route(new NextRequest("http://localhost/api/x"), {
      params: Promise.resolve({ id: "chat-1" }),
    });

    await expect(response.json()).resolves.toEqual({ id: "chat-1" });
  });

  it("returns the auth refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const route = withSession(handler);
    const response = await route(new NextRequest("http://localhost/api/x"));

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
  });
});
