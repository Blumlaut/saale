/** One event row as the event endpoints return it. */
interface CalendarEventRow {
  id: string;
  uid: string;
  calendarId: string;
  summary: string;
  description: string | null;
  location: string | null;
  url: string | null;
  status: string | null;
  transparency: string | null;
  dtStart: Date;
  dtEnd: Date | null;
  allDay: boolean;
  timeZone: string | null;
  recurrenceRule: string | null;
  source: string;
  createdAt: Date;
  updatedAt: Date;
}

/** The event fields both read endpoints carry, dates written as ISO strings. */
export function serializeCalendarEvent(
  event: CalendarEventRow,
  calendar: { name: string; color: string | null },
) {
  return {
    id: event.id,
    uid: event.uid,
    calendarId: event.calendarId,
    calendarName: calendar.name,
    calendarColor: calendar.color,
    summary: event.summary,
    description: event.description,
    location: event.location,
    url: event.url,
    status: event.status,
    transparency: event.transparency,
    dtStart: event.dtStart.toISOString(),
    dtEnd: event.dtEnd?.toISOString() ?? null,
    allDay: event.allDay,
    timeZone: event.timeZone,
    recurrenceRule: event.recurrenceRule,
    source: event.source,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
  };
}
