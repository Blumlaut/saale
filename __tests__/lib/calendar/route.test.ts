import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { mockRequireCalendarAccountOwner, mockRequireCalendarEventOwner, mockCalendarFindUnique } =
  vi.hoisted(() => ({
    mockRequireCalendarAccountOwner: vi.fn(),
    mockRequireCalendarEventOwner: vi.fn(),
    mockCalendarFindUnique: vi.fn(),
  }));

vi.mock("@/lib/auth", () => ({
  requireCalendarAccountOwner: mockRequireCalendarAccountOwner,
  requireCalendarEventOwner: mockRequireCalendarEventOwner,
}));

vi.mock("@/lib/db", () => ({
  prisma: { calendar: { findUnique: mockCalendarFindUnique } },
}));

import { withCalendarAccountOwner, withOwnedEventCalendar } from "@/lib/calendar/route";

function request() {
  return new NextRequest("http://localhost/api/calendar/events/e1");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withCalendarAccountOwner", () => {
  it("hands the owned account and the path params to the handler", async () => {
    const account = { id: "acc-1", userId: "user-1", accountType: "caldav" };
    mockRequireCalendarAccountOwner.mockResolvedValue({ ok: true, account });
    const route = withCalendarAccountOwner<{ accountId: string }>(
      async ({ account, accountId, params }) => NextResponse.json({ account, accountId, params }),
    );

    const response = await route(request(), { params: Promise.resolve({ accountId: "acc-1" }) });

    await expect(response.json()).resolves.toEqual({
      account,
      accountId: "acc-1",
      params: { accountId: "acc-1" },
    });
  });

  it("returns the auth refusal without running the handler", async () => {
    const denial = NextResponse.json({ error: "Not found" }, { status: 404 });
    mockRequireCalendarAccountOwner.mockResolvedValue({ ok: false, response: denial });
    const handler = vi.fn();

    const route = withCalendarAccountOwner(handler);
    const response = await route(request(), { params: Promise.resolve({ accountId: "acc-1" }) });

    expect(response).toBe(denial);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("withOwnedEventCalendar", () => {
  const event = { id: "e1", calendarId: "cal-1" };

  it("hands the event and its calendar with the account to the handler", async () => {
    mockRequireCalendarEventOwner.mockResolvedValue({ ok: true, userId: "user-1", event });
    const calendar = { id: "cal-1", account: { accountType: "caldav" } };
    mockCalendarFindUnique.mockResolvedValue(calendar);
    const route = withOwnedEventCalendar<{ eventId: string }>(
      async ({ event, calendar, eventId }) => NextResponse.json({ event, calendar, eventId }),
    );

    const response = await route(request(), { params: Promise.resolve({ eventId: "e1" }) });

    await expect(response.json()).resolves.toEqual({ event, calendar, eventId: "e1" });
    expect(mockCalendarFindUnique).toHaveBeenCalledWith({
      where: { id: "cal-1" },
      include: { account: true },
    });
  });

  it("404s when the event's calendar is gone", async () => {
    mockRequireCalendarEventOwner.mockResolvedValue({ ok: true, userId: "user-1", event });
    mockCalendarFindUnique.mockResolvedValue(null);
    const handler = vi.fn();

    const route = withOwnedEventCalendar(handler);
    const response = await route(request(), { params: Promise.resolve({ eventId: "e1" }) });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Not found" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns the auth refusal without looking up a calendar", async () => {
    const denial = NextResponse.json({ error: "Not found" }, { status: 404 });
    mockRequireCalendarEventOwner.mockResolvedValue({ ok: false, response: denial });
    const route = withOwnedEventCalendar(vi.fn());

    const response = await route(request(), { params: Promise.resolve({ eventId: "e1" }) });

    expect(response).toBe(denial);
    expect(mockCalendarFindUnique).not.toHaveBeenCalled();
  });
});
