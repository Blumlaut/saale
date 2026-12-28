import type { NextRequest } from "next/server";

export interface CalendarEventFilters {
  from: string | null;
  to: string | null;
  /** null when the request did not filter by calendar. */
  calendarIds: string[] | null;
}

/** The query params the event list and the export both take. */
export function parseCalendarEventFilters(request: NextRequest): CalendarEventFilters {
  const { searchParams } = new URL(request.url);
  const calendarIds = searchParams.get("calendarIds");
  return {
    from: searchParams.get("from"),
    to: searchParams.get("to"),
    calendarIds: calendarIds
      ? calendarIds
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean)
      : null,
  };
}

/** The events a user can see: on their own enabled calendars. */
export function ownedEnabledEventScope(userId: string) {
  return {
    calendar: {
      account: { userId },
      enabled: true,
    },
  };
}

/** The filters and the event scope the list and the export both start from. */
export function calendarEventQuery(request: NextRequest, userId: string) {
  return {
    ...parseCalendarEventFilters(request),
    where: ownedEnabledEventScope(userId) as Record<string, unknown>,
  };
}
