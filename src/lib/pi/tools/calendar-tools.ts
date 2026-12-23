import { type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { prisma } from "@/lib/db";
import { defineStructuredTool } from "@/lib/pi/tools/tool-result";
import { pushEventToCalDAV } from "@/lib/calendar/caldav";
import { searchCalendarEvents, type CalendarEventHit } from "@/lib/search/sources";
import {
  defaultEventEnd,
  resolveEventTimeUpdate,
  resolveNewEventTimes,
} from "@/lib/calendar/event-times";
import { formatWallClock } from "@/lib/calendar/timezone";
import { newId } from "@/lib/ids";

/** Shape a stored event the way every read-only calendar tool reports it. */
function serializeEvent(e: CalendarEventHit) {
  return {
    id: e.id,
    uid: e.uid,
    summary: e.summary,
    description: e.description,
    location: e.location,
    dtStart: e.dtStart.toISOString(),
    dtEnd: e.dtEnd?.toISOString() ?? null,
    timeZone: e.timeZone,
    allDay: e.allDay,
    calendarName: e.calendarName,
    calendarColor: e.calendarColor,
  };
}

/** An event as queryEvents serializes it, for the read-only listing tools. */
const calendarEventSchema = Type.Object({
  id: Type.String(),
  uid: Type.String(),
  summary: Type.String(),
  description: Type.Union([Type.String(), Type.Null()]),
  location: Type.Union([Type.String(), Type.Null()]),
  dtStart: Type.String(),
  dtEnd: Type.Union([Type.String(), Type.Null()]),
  /** IANA zone the event's wall-clock times are read in. */
  timeZone: Type.Union([Type.String(), Type.Null()]),
  allDay: Type.Boolean(),
  calendarName: Type.String(),
  calendarColor: Type.Union([Type.String(), Type.Null()]),
});

const calendarListSchema = Type.Object({
  count: Type.Integer(),
  calendars: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      color: Type.Union([Type.String(), Type.Null()]),
      accountName: Type.String(),
      eventCount: Type.Integer(),
    }),
  ),
});

const calendarUpcomingSchema = Type.Object({
  from: Type.String(),
  to: Type.String(),
  count: Type.Integer(),
  events: Type.Array(calendarEventSchema),
});

const calendarSearchSchema = Type.Object({
  query: Type.String(),
  count: Type.Integer(),
  events: Type.Array(calendarEventSchema),
});

/** The event a create reports. the full set of fields it writes back. */
const calendarCreatedEventSchema = Type.Object({
  id: Type.String(),
  uid: Type.String(),
  summary: Type.String(),
  dtStart: Type.String(),
  dtEnd: Type.Union([Type.String(), Type.Null()]),
  timeZone: Type.Union([Type.String(), Type.Null()]),
  localStart: Type.Union([Type.String(), Type.Null()]),
});

const calendarCreateSchema = Type.Object({
  created: Type.Boolean(),
  event: calendarCreatedEventSchema,
  caldavPush: Type.String(),
});

/** The event an update reports. no uid, which the response does not carry. */
const calendarUpdatedEventSchema = Type.Object({
  id: Type.String(),
  summary: Type.String(),
  dtStart: Type.String(),
  dtEnd: Type.Union([Type.String(), Type.Null()]),
  timeZone: Type.Union([Type.String(), Type.Null()]),
  localStart: Type.Union([Type.String(), Type.Null()]),
});

const calendarUpdateSchema = Type.Object({
  updated: Type.Boolean(),
  event: calendarUpdatedEventSchema,
});

const calendarDeleteSchema = Type.Object({
  deleted: Type.Boolean(),
  id: Type.String(),
  summary: Type.String(),
});

/**
 * Create calendar tools with userId injection for user isolation.
 * All queries are scoped to the authenticated user's calendars.
 * Returns an array of tool definitions for direct spread into the agent session.
 */
export function createCalendarTools(userId: string): ToolDefinition[] {
  /** Find a single event, scoped to user */
  async function findEventByUser(eventId: string, options?: { includeCalendar?: boolean }) {
    return prisma.calendarEvent.findFirst({
      where: {
        id: eventId,
        calendar: { account: { userId } },
      },
      ...(options?.includeCalendar ? { include: { calendar: true } } : {}),
    });
  }

  /** Fetch events with user isolation and serialize for tool response */
  async function queryEvents(whereClause: Record<string, unknown>) {
    const events = await prisma.calendarEvent.findMany({
      where: whereClause,
      orderBy: { dtStart: "asc" },
      take: 20,
      include: {
        calendar: {
          select: { id: true, name: true, color: true },
        },
      },
    });

    return events.map((e) =>
      serializeEvent({ ...e, calendarName: e.calendar.name, calendarColor: e.calendar.color }),
    );
  }

  return [
    // ─── calendar_list ──────────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_list",
      label: "List Calendars",
      description: "List all connected calendars with their names, colors, and event counts.",
      parameters: Type.Object({}),
      outputSchema: calendarListSchema,
      execute: async (_toolCallId, _params) => {
        const calendars = await prisma.calendar.findMany({
          where: {
            account: { userId },
            enabled: true,
          },
          select: {
            id: true,
            name: true,
            color: true,
            enabled: true,
            _count: { select: { events: true } },
            account: { select: { name: true } },
          },
          orderBy: { name: "asc" },
        });

        return {
          value: {
            count: calendars.length,
            calendars: calendars.map((c) => ({
              id: c.id,
              name: c.name,
              color: c.color,
              accountName: c.account.name,
              eventCount: c._count.events,
            })),
          },
          details: { count: calendars.length },
        };
      },
    }),

    // ─── calendar_upcoming ──────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_upcoming",
      label: "Upcoming Events",
      description:
        "Get upcoming calendar events. Specify hours or days to look ahead (default: next 24 hours).",
      parameters: Type.Object({
        hours: Type.Optional(
          Type.Integer({
            description: "Hours to look ahead. Mutually exclusive with 'days'.",
          }),
        ),
        days: Type.Optional(
          Type.Integer({
            description: "Days to look ahead. Mutually exclusive with 'hours'.",
          }),
        ),
        limit: Type.Optional(
          Type.Integer({
            description: "Maximum number of events to return. Default: 20.",
            default: 20,
          }),
        ),
      }),
      outputSchema: calendarUpcomingSchema,
      execute: async (_toolCallId, params) => {
        const now = new Date();
        const end = new Date();
        if (params.days) {
          end.setDate(end.getDate() + params.days);
        } else if (params.hours) {
          end.setHours(end.getHours() + params.hours);
        } else {
          end.setHours(end.getHours() + 24);
        }

        const events = await queryEvents({
          calendar: { account: { userId }, enabled: true },
          dtStart: { gte: now, lte: end },
        });

        // Structured metadata for UI rendering (calendar cards)
        const calMeta = {
          _saaleCalMeta: {
            type: "calendar_upcoming" as const,
            from: now.toISOString(),
            to: end.toISOString(),
            count: events.length,
            events,
          },
        };

        return {
          value: {
            from: now.toISOString(),
            to: end.toISOString(),
            count: events.length,
            events,
          },
          meta: calMeta,
          details: { count: events.length },
        };
      },
    }),

    // ─── calendar_search ────────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_search",
      label: "Search Events",
      description:
        "Search calendar events by keyword, best match first. Matches title, location, and description. " +
        "Every word must appear somewhere in the event. Spelling and word forms are forgiven.",
      parameters: Type.Object({
        query: Type.String({
          description:
            'Search words. Every word has to match, e.g. "dentist monday" finds only events with both.',
        }),
        limit: Type.Optional(
          Type.Integer({
            description: "Maximum results. Default: 20.",
            default: 20,
          }),
        ),
      }),
      outputSchema: calendarSearchSchema,
      execute: async (_toolCallId, params) => {
        if (!params.query.trim()) {
          return { value: { query: params.query, count: 0, events: [] }, details: { count: 0 } };
        }

        const events = (
          await searchCalendarEvents(userId, params.query, { limit: params.limit ?? 20 })
        ).map(serializeEvent);

        // Structured metadata for UI rendering (calendar cards)
        const calMeta = {
          _saaleCalMeta: {
            type: "calendar_search" as const,
            query: params.query,
            count: events.length,
            events,
          },
        };

        return {
          value: {
            query: params.query,
            count: events.length,
            events,
          },
          meta: calMeta,
          details: { count: events.length },
        };
      },
    }),

    // ─── calendar_create ────────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_create",
      label: "Create Event",
      description:
        "Create a new calendar event. Times without an offset are read as wall-clock times in the given timeZone (UTC when none is given); times with an offset are stored as-is. If the target calendar is CalDAV-synced, the event is pushed to the remote server.",
      parameters: Type.Object({
        calendarId: Type.String({
          description: "Calendar ID to create the event in.",
        }),
        summary: Type.String({
          description: "Event title.",
        }),
        dtStart: Type.String({
          description:
            "Start datetime (ISO 8601). Without an offset it is wall-clock time in 'timeZone', e.g. '2026-01-15T09:00:00' with timeZone 'Europe/Athens'.",
        }),
        dtEnd: Type.Optional(
          Type.String({
            description:
              "End datetime (ISO 8601), read the same way as dtStart. Defaults to start + 1 hour.",
          }),
        ),
        description: Type.Optional(
          Type.String({
            description: "Event description.",
          }),
        ),
        location: Type.Optional(
          Type.String({
            description: "Event location.",
          }),
        ),
        allDay: Type.Optional(
          Type.Boolean({
            description: "Whether this is an all-day event (dates are stored as UTC dates).",
          }),
        ),
        timeZone: Type.Optional(
          Type.String({
            description:
              "IANA timezone the times are written in (e.g. 'Europe/Berlin'). Required for wall-clock times that are not UTC.",
          }),
        ),
        recurrenceRule: Type.Optional(
          Type.String({
            description: "RRULE string for recurring events.",
          }),
        ),
      }),
      outputSchema: calendarCreateSchema,
      execute: async (_toolCallId, params) => {
        // Verify calendar belongs to user
        const calendar = await prisma.calendar.findFirst({
          where: {
            id: params.calendarId,
            account: { userId },
          },
          include: { account: true },
        });
        if (!calendar) {
          throw new Error(`Calendar ${params.calendarId} not found`);
        }

        const times = resolveNewEventTimes({
          dtStart: params.dtStart,
          dtEnd: params.dtEnd ?? null,
          timeZone: params.timeZone ?? null,
          allDay: params.allDay ?? false,
        });
        const dtEnd = times.dtEnd ?? defaultEventEnd(times.dtStart);

        const uid = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@saale`;
        const eventData = {
          uid,
          summary: params.summary,
          description: params.description ?? null,
          location: params.location ?? null,
          dtStart: times.dtStart,
          dtEnd,
          allDay: params.allDay ?? false,
          timeZone: times.timeZone,
          recurrenceRule: params.recurrenceRule ?? null,
          status: null,
          transparency: null,
        };

        const event = await prisma.calendarEvent.create({
          data: {
            id: newId(),
            calendarId: params.calendarId,
            ...eventData,
            source: "manual",
          },
        });

        // Push to CalDAV if applicable
        let caldavResult: { success: boolean; error: string | null } | null = null;
        if (calendar.remoteId) {
          caldavResult = await pushEventToCalDAV(params.calendarId, eventData);
        }

        return {
          value: {
            created: true,
            event: {
              id: event.id,
              uid: event.uid,
              summary: event.summary,
              dtStart: event.dtStart.toISOString(),
              dtEnd: event.dtEnd?.toISOString() ?? null,
              timeZone: event.timeZone,
              localStart: event.timeZone ? formatWallClock(event.dtStart, event.timeZone) : null,
            },
            caldavPush: caldavResult
              ? caldavResult.success
                ? "pushed"
                : `failed: ${caldavResult.error}`
              : "not a caldav calendar",
          },
          details: { id: event.id, caldavPush: caldavResult?.success ?? false },
        };
      },
    }),

    // ─── calendar_update ────────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_update",
      label: "Update Event",
      description:
        "Update an existing calendar event by its ID. Times without an offset are read as wall-clock times in the event's timeZone (pass one to anchor them elsewhere). Changing only timeZone keeps the local time and moves the event.",
      parameters: Type.Object({
        id: Type.String({
          description: "Event ID.",
        }),
        summary: Type.Optional(
          Type.String({
            description: "New event title.",
          }),
        ),
        dtStart: Type.Optional(
          Type.String({
            description:
              "New start datetime (ISO 8601). Without an offset it is wall-clock time in 'timeZone', e.g. '2026-01-15T09:00:00'.",
          }),
        ),
        dtEnd: Type.Optional(
          Type.String({
            description: "New end datetime (ISO 8601), read the same way as dtStart.",
          }),
        ),
        timeZone: Type.Optional(
          Type.String({
            description:
              "IANA timezone for the times (e.g. 'Europe/Berlin'). Pass an empty string to clear it. Changing it alone keeps the local time and moves the event.",
          }),
        ),
        description: Type.Optional(
          Type.String({
            description: "New description.",
          }),
        ),
        location: Type.Optional(
          Type.String({
            description: "New location.",
          }),
        ),
        allDay: Type.Optional(
          Type.Boolean({
            description: "Whether this is an all-day event.",
          }),
        ),
      }),
      outputSchema: calendarUpdateSchema,
      execute: async (_toolCallId, params) => {
        const event = await findEventByUser(params.id);
        if (!event) {
          throw new Error(`Event ${params.id} not found`);
        }

        const timeUpdate = resolveEventTimeUpdate(
          {
            dtStart: event.dtStart,
            dtEnd: event.dtEnd,
            timeZone: event.timeZone,
            allDay: event.allDay,
          },
          {
            dtStart: params.dtStart,
            dtEnd: params.dtEnd,
            timeZone: params.timeZone,
            allDay: params.allDay,
          },
        );

        const updateData: Record<string, unknown> = {};
        if (params.summary !== undefined) updateData.summary = params.summary;
        if (params.description !== undefined) updateData.description = params.description;
        if (params.location !== undefined) updateData.location = params.location;
        if (params.allDay !== undefined) updateData.allDay = params.allDay;
        if (timeUpdate.dtStart !== undefined) updateData.dtStart = timeUpdate.dtStart;
        if (timeUpdate.dtEnd !== undefined) updateData.dtEnd = timeUpdate.dtEnd;
        if (timeUpdate.timeZone !== undefined) updateData.timeZone = timeUpdate.timeZone;

        const updated = await prisma.calendarEvent.update({
          where: { id: params.id },
          data: updateData,
        });

        return {
          value: {
            updated: true,
            event: {
              id: updated.id,
              summary: updated.summary,
              dtStart: updated.dtStart.toISOString(),
              dtEnd: updated.dtEnd?.toISOString() ?? null,
              timeZone: updated.timeZone,
              localStart: updated.timeZone
                ? formatWallClock(updated.dtStart, updated.timeZone)
                : null,
            },
          },
          details: { id: updated.id },
        };
      },
    }),

    // ─── calendar_delete ────────────────────────────────────────────────────

    defineStructuredTool({
      name: "calendar_delete",
      label: "Delete Event",
      description: "Delete a calendar event by its ID.",
      parameters: Type.Object({
        id: Type.String({
          description: "Event ID to delete.",
        }),
      }),
      outputSchema: calendarDeleteSchema,
      execute: async (_toolCallId, params) => {
        const event = await findEventByUser(params.id, { includeCalendar: true });
        if (!event) {
          throw new Error(`Event ${params.id} not found`);
        }

        await prisma.calendarEvent.delete({
          where: { id: params.id },
        });

        return {
          value: {
            deleted: true,
            id: params.id,
            summary: event.summary,
          },
          details: { id: params.id },
        };
      },
    }),
  ];
}
