import { describe, expect, it } from "vitest";
import type { NextRequest } from "next/server";

import {
  calendarEventQuery,
  ownedEnabledEventScope,
  parseCalendarEventFilters,
} from "@/lib/calendar/event-query";

function request(url: string) {
  return new Request(url) as unknown as NextRequest;
}

describe("parseCalendarEventFilters", () => {
  it("reads the date range and trims the calendar id list", () => {
    const filters = parseCalendarEventFilters(
      request("http://localhost/events?from=2026-01-01&to=2026-02-01&calendarIds=a, b ,,c"),
    );

    expect(filters).toEqual({
      from: "2026-01-01",
      to: "2026-02-01",
      calendarIds: ["a", "b", "c"],
    });
  });

  it("leaves the calendar filter null when the param is absent", () => {
    const filters = parseCalendarEventFilters(request("http://localhost/events"));

    expect(filters).toEqual({ from: null, to: null, calendarIds: null });
  });

  it("keeps an empty id list when the param is present but blank", () => {
    const filters = parseCalendarEventFilters(request("http://localhost/events?calendarIds=,,,"));

    expect(filters.calendarIds).toEqual([]);
  });
});

describe("ownedEnabledEventScope", () => {
  it("scopes events to the user's enabled calendars", () => {
    expect(ownedEnabledEventScope("user-1")).toEqual({
      calendar: { account: { userId: "user-1" }, enabled: true },
    });
  });
});

describe("calendarEventQuery", () => {
  it("carries the filters and the user's event scope together", () => {
    const parsed = calendarEventQuery(
      request("http://localhost/events?from=2026-01-01&calendarIds=a"),
      "user-1",
    );

    expect(parsed).toEqual({
      from: "2026-01-01",
      to: null,
      calendarIds: ["a"],
      where: { calendar: { account: { userId: "user-1" }, enabled: true } },
    });
  });
});
