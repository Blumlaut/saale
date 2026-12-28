import { describe, expect, it } from "vitest";

import { parsedEventColumns } from "@/lib/calendar/event-data";
import type { ParsedEvent } from "@/lib/calendar/ics-import";

const parsed: ParsedEvent = {
  uid: "evt-1",
  summary: "Standup",
  description: null,
  location: "Room 2",
  url: null,
  status: "CONFIRMED",
  transparency: null,
  sequence: 3,
  dtStart: new Date("2026-01-15T09:00:00.000Z"),
  dtEnd: null,
  allDay: false,
  timeZone: "Europe/Athens",
  recurrenceRule: "FREQ=WEEKLY",
  alerts: [{ triggerMinutes: 10, action: "DISPLAY" }],
};

describe("parsedEventColumns", () => {
  it("maps a parsed event to the event row columns", () => {
    expect(parsedEventColumns(parsed)).toEqual({
      uid: "evt-1",
      summary: "Standup",
      description: null,
      location: "Room 2",
      url: null,
      status: "CONFIRMED",
      transparency: null,
      sequence: 3,
      dtStart: new Date("2026-01-15T09:00:00.000Z"),
      dtEnd: null,
      allDay: false,
      timeZone: "Europe/Athens",
      recurrenceRule: "FREQ=WEEKLY",
      alerts: JSON.stringify([{ triggerMinutes: 10, action: "DISPLAY" }]),
    });
  });

  it("stores no alerts when the event has none", () => {
    expect(parsedEventColumns({ ...parsed, alerts: [] }).alerts).toBe(JSON.stringify([]));
  });
});
