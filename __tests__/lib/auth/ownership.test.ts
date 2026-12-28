import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  hasPermission: vi.fn(),
  findFirst: {
    emailAccount: vi.fn(),
    calendarAccount: vi.fn(),
    chatSession: vi.fn(),
    memory: vi.fn(),
    calendarEvent: vi.fn(),
    calendar: vi.fn(),
    calendarSubscription: vi.fn(),
    queueTask: vi.fn(),
    emailMessage: vi.fn(),
    task: vi.fn(),
  },
}));

vi.mock("@/auth", () => ({
  getAuth: async () => ({ api: { getSession: mocks.getSession } }),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findFirst: mocks.findFirst.emailAccount },
    calendarAccount: { findFirst: mocks.findFirst.calendarAccount },
    chatSession: { findFirst: mocks.findFirst.chatSession },
    memory: { findFirst: mocks.findFirst.memory },
    calendarEvent: { findFirst: mocks.findFirst.calendarEvent },
    calendar: { findFirst: mocks.findFirst.calendar },
    calendarSubscription: { findFirst: mocks.findFirst.calendarSubscription },
    queueTask: { findFirst: mocks.findFirst.queueTask },
    emailMessage: { findFirst: mocks.findFirst.emailMessage },
    task: { findFirst: mocks.findFirst.task },
  },
}));

vi.mock("@/lib/permissions/check", () => ({
  hasPermission: mocks.hasPermission,
}));

import {
  requireAccountOwner,
  requireCalendarEventOwner,
  requireCalendarOwner,
  requireChatSessionOwner,
  requireMemoryOwner,
  requirePermission,
  requireTaskOwner,
} from "@/lib/auth";

function signedIn(userId = "user-1") {
  mocks.getSession.mockResolvedValue({ user: { id: userId, email: "ada@example.com" } });
}

describe("ownership checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers 401 without a session and never queries", async () => {
    mocks.getSession.mockResolvedValue(null);

    const result = await requireChatSessionOwner("session-1");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mocks.findFirst.chatSession).not.toHaveBeenCalled();
  });

  it("scopes the lookup to the owner and answers 404 for a foreign id", async () => {
    signedIn("user-1");
    mocks.findFirst.chatSession.mockResolvedValue(null);

    const result = await requireChatSessionOwner("session-1");

    expect(mocks.findFirst.chatSession).toHaveBeenCalledWith({
      where: { id: "session-1", userId: "user-1" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(404);
    await expect(result.response.json()).resolves.toEqual({ error: "Not found" });
  });

  it("returns the row and the caller's id when the row is theirs", async () => {
    signedIn("user-1");
    const session = { id: "session-1", userId: "user-1" };
    mocks.findFirst.chatSession.mockResolvedValue(session);

    const result = await requireChatSessionOwner("session-1");

    expect(result).toEqual({ ok: true, session, userId: "user-1" });
  });

  it("checks calendar ownership through the account relation", async () => {
    signedIn("user-7");
    const calendar = { id: "cal-1" };
    mocks.findFirst.calendar.mockResolvedValue(calendar);

    const result = await requireCalendarOwner("cal-1");

    expect(mocks.findFirst.calendar).toHaveBeenCalledWith({
      where: { id: "cal-1", account: { userId: "user-7" } },
    });
    expect(result).toEqual({ ok: true, calendar, userId: "user-7" });
  });

  it("checks calendar event ownership through the calendar's account", async () => {
    signedIn("user-7");
    mocks.findFirst.calendarEvent.mockResolvedValue(null);

    const result = await requireCalendarEventOwner("event-1");

    expect(mocks.findFirst.calendarEvent).toHaveBeenCalledWith({
      where: { id: "event-1", calendar: { account: { userId: "user-7" } } },
    });
    expect(result.ok).toBe(false);
  });

  it("keeps each resource's own not-found message", async () => {
    signedIn();
    mocks.findFirst.memory.mockResolvedValue(null);
    mocks.findFirst.task.mockResolvedValue(null);

    const memory = await requireMemoryOwner("memory-1");
    const task = await requireTaskOwner("task-1");

    expect(memory.ok).toBe(false);
    expect(task.ok).toBe(false);
    if (memory.ok || task.ok) return;
    expect(memory.response.status).toBe(404);
    await expect(memory.response.json()).resolves.toEqual({ error: "Memory not found" });
    await expect(task.response.json()).resolves.toEqual({ error: "Task not found" });
  });

  it("returns the account without a caller id", async () => {
    signedIn("user-1");
    const account = { id: "account-1" };
    mocks.findFirst.emailAccount.mockResolvedValue(account);

    const result = await requireAccountOwner("account-1");

    expect(result).toEqual({ ok: true, account });
  });
});

describe("requirePermission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);

    const result = await requirePermission("admin", "users");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mocks.hasPermission).not.toHaveBeenCalled();
  });

  it("answers 403 when the role does not hold the grant", async () => {
    signedIn("user-1");
    mocks.hasPermission.mockResolvedValue(false);

    const result = await requirePermission("admin", "users");

    expect(mocks.hasPermission).toHaveBeenCalledWith("user-1", "admin", "users");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    await expect(result.response.json()).resolves.toEqual({ error: "Forbidden" });
  });

  it("passes the caller's id on when the grant is held", async () => {
    signedIn("user-1");
    mocks.hasPermission.mockResolvedValue(true);

    const result = await requirePermission("admin", "users");

    expect(result).toEqual({ ok: true, user: { id: "user-1" } });
  });

  it("keeps the 401 body identical to requireSession's", async () => {
    mocks.getSession.mockResolvedValue(null);

    const result = await requirePermission("admin", "users");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const expected = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    expect(result.response.status).toBe(expected.status);
    await expect(result.response.json()).resolves.toEqual(await expected.json());
  });
});
