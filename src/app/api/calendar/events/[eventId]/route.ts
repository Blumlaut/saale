import { NextResponse } from "next/server";
import { pushUpdateToCalDAV, pushDeleteToCalDAV } from "@/lib/calendar/caldav";
import { withOwnedEventCalendar } from "@/lib/calendar/route";
import { prisma } from "@/lib/db";
import { resolveEventTimeUpdate } from "@/lib/calendar/event-times";
import { serializeCalendarEvent } from "@/lib/calendar/event-summary";
import type { ICSExportEvent } from "@/lib/calendar/ics-export";

/**
 * GET /api/calendar/events/:eventId. Get a single event
 */
export const GET = withOwnedEventCalendar<{ eventId: string }>(async ({ event, calendar }) => {
  return NextResponse.json({
    event: serializeCalendarEvent(event, calendar),
  });
});

/**
 * PATCH /api/calendar/events/:eventId. Update an event
 */
export const PATCH = withOwnedEventCalendar<{ eventId: string }>(
  async ({ request, eventId, event, calendar }) => {
    const body = await request.json();
    const updateData: Record<string, unknown> = {};

    if (body.summary !== undefined) updateData.summary = body.summary;
    if (body.description !== undefined) updateData.description = body.description;
    if (body.location !== undefined) updateData.location = body.location;
    if (body.allDay !== undefined) updateData.allDay = body.allDay;
    if (body.recurrenceRule !== undefined) updateData.recurrenceRule = body.recurrenceRule;
    if (body.status !== undefined) updateData.status = body.status;
    if (body.transparency !== undefined) updateData.transparency = body.transparency;

    try {
      const timeUpdate = resolveEventTimeUpdate(
        {
          dtStart: event.dtStart,
          dtEnd: event.dtEnd,
          timeZone: event.timeZone,
          allDay: event.allDay,
        },
        {
          dtStart: body.dtStart,
          dtEnd: body.dtEnd,
          timeZone: body.timeZone,
          allDay: body.allDay,
        },
      );
      if (timeUpdate.dtStart !== undefined) updateData.dtStart = timeUpdate.dtStart;
      if (timeUpdate.dtEnd !== undefined) updateData.dtEnd = timeUpdate.dtEnd;
      if (timeUpdate.timeZone !== undefined) updateData.timeZone = timeUpdate.timeZone;
    } catch (err) {
      console.error(`Rejected update with invalid times for event ${eventId}:`, err);
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid event times" },
        { status: 400 },
      );
    }

    const updated = await prisma.calendarEvent.update({
      where: { id: eventId },
      data: updateData,
    });

    // Push to CalDAV if this is a CalDAV calendar
    if (calendar.account.accountType === "caldav" && event.source === "caldav") {
      const icsEvent: ICSExportEvent & { url?: string; sequence?: number } = {
        uid: updated.uid,
        summary: updated.summary,
        description: updated.description,
        location: updated.location,
        dtStart: updated.dtStart,
        dtEnd: updated.dtEnd,
        allDay: updated.allDay,
        timeZone: updated.timeZone,
        recurrenceRule: updated.recurrenceRule,
        status: updated.status,
        transparency: updated.transparency,
        ...(updated.url ? { url: updated.url } : {}),
        sequence: updated.sequence,
      };

      const result = await pushUpdateToCalDAV(event.calendarId, icsEvent);
      if (!result.success) {
        console.error(`Failed to push update to CalDAV: ${result.error}`);
        // Don't fail the request. local update succeeded
      }
    }

    return NextResponse.json({
      event: {
        id: updated.id,
        summary: updated.summary,
        dtStart: updated.dtStart.toISOString(),
        dtEnd: updated.dtEnd?.toISOString() ?? null,
        timeZone: updated.timeZone,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  },
);

/**
 * DELETE /api/calendar/events/:eventId. Delete an event
 */
export const DELETE = withOwnedEventCalendar<{ eventId: string }>(
  async ({ eventId, event, calendar }) => {
    // Delete from CalDAV first if this is a CalDAV event
    if (calendar.account.accountType === "caldav" && event.source === "caldav" && event.url) {
      const result = await pushDeleteToCalDAV(event.calendarId, event.url);
      if (!result.success) {
        console.error(`Failed to push delete to CalDAV: ${result.error}`);
        // Don't fail the request. proceed with local delete
      }
    }

    await prisma.calendarEvent.delete({
      where: { id: eventId },
    });

    return NextResponse.json({ ok: true });
  },
);
