import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireSession, mockFindFirst } = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockFindFirst: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireSession: mockRequireSession }));
vi.mock("@/lib/db", () => ({ prisma: { scriptWatcher: { findFirst: mockFindFirst } } }));

import { withOwnedWatcher, withWatcherSession } from "@/lib/watchers/route";

const request = () => new NextRequest("http://localhost/api/automations/w1");
const context = { params: Promise.resolve({ id: "w1" }) };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withWatcherSession", () => {
  it("hands the signed-in user and the automation id to the handler", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
    const route = withWatcherSession(async ({ id, userId }) => NextResponse.json({ id, userId }));

    const response = await route(request(), context);

    await expect(response.json()).resolves.toEqual({ id: "w1", userId: "user-1" });
  });

  it("returns the 401 without running the handler", async () => {
    const denial = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    mockRequireSession.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const response = await withWatcherSession(handler)(request(), context);

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("withOwnedWatcher", () => {
  it("hands over the automation the caller owns", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
    mockFindFirst.mockResolvedValue({ id: "w1", userId: "user-1" });
    const route = withOwnedWatcher(async ({ id, watcher }) => NextResponse.json({ id, watcher }));

    const response = await route(request(), context);

    await expect(response.json()).resolves.toEqual({
      id: "w1",
      watcher: { id: "w1", userId: "user-1" },
    });
    expect(mockFindFirst).toHaveBeenCalledWith({ where: { id: "w1", userId: "user-1" } });
  });

  it("answers 404 for another account's automation without running the handler", async () => {
    mockRequireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
    mockFindFirst.mockResolvedValue(null);
    const handler = vi.fn();

    const response = await withOwnedWatcher(handler)(request(), context);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Automation not found" });
    expect(handler).not.toHaveBeenCalled();
  });
});
