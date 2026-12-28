import type { ParsedEvent } from "./ics-import";

/** The CalendarEvent columns every parsed ICS import writes. */
export function parsedEventColumns(evt: ParsedEvent) {
  return {
    uid: evt.uid,
    summary: evt.summary,
    description: evt.description ?? null,
    location: evt.location ?? null,
    url: evt.url ?? null,
    status: evt.status ?? null,
    transparency: evt.transparency ?? null,
    sequence: evt.sequence,
    dtStart: evt.dtStart,
    dtEnd: evt.dtEnd ?? null,
    allDay: evt.allDay,
    timeZone: evt.timeZone ?? null,
    recurrenceRule: evt.recurrenceRule ?? null,
    alerts: evt.alerts ? JSON.stringify(evt.alerts) : null,
  };
}
