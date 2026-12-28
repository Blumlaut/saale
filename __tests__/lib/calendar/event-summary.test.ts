import { describe, expect, it } from "vitest";

import { serializeCalendarEvent } from "@/lib/calendar/event-summary";

const event = {
  id: "evt-1",
  uid: "uid-1",
  calendarId: "cal-1",
  summary: "Dentist",
  description: "Checkup",
  location: null,
  url: null,
  status: "CONFIRMED",
  transparency: null,
  dtStart: new Date("2026-01-15T09:00:00.000Z"),
  dtEnd: new Date("2026-01-15T10:00:00.000Z"),
  allDay: false,
  timeZone: "Europe/Athens",
  recurrenceRule: null,
  source: "manual",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
};

describe("serializeCalendarEvent", () => {
  it("writes the event with its calendar and ISO dates", () => {
    expect(serializeCalendarEvent(event, { name: "Personal", color: "#3b82f6" })).toEqual({
      id: "evt-1",
      uid: "uid-1",
      calendarId: "cal-1",
      calendarName: "Personal",
      calendarColor: "#3b82f6",
      summary: "Dentist",
      description: "Checkup",
      location: null,
      url: null,
      status: "CONFIRMED",
      transparency: null,
      dtStart: "2026-01-15T09:00:00.000Z",
      dtEnd: "2026-01-15T10:00:00.000Z",
      allDay: false,
      timeZone: "Europe/Athens",
      recurrenceRule: null,
      source: "manual",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
  });

  it("keeps a missing end and calendar color null", () => {
    const serialized = serializeCalendarEvent(
      { ...event, dtEnd: null },
      { name: "Personal", color: null },
    );

    expect(serialized.dtEnd).toBeNull();
    expect(serialized.calendarColor).toBeNull();
  });
});
