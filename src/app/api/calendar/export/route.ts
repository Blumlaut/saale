import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseCalendarEventFilters, ownedEnabledEventScope } from "@/lib/calendar/event-query";
import { generateICSBulk } from "@/lib/calendar/ics-export";
import { getWorkspaceName } from "@/lib/branding/workspace";

/**
 * GET /api/calendar/export. Export events as .ics file
 * Query params: from, to, calendarIds (comma-separated)
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { from, to, calendarIds } = parseCalendarEventFilters(request);

  const where: Record<string, unknown> = ownedEnabledEventScope(authResult.user.id);

  const dtStartFilter: Record<string, unknown> = {};
  if (from) dtStartFilter.gte = new Date(from);
  if (to) dtStartFilter.lte = new Date(to);
  if (Object.keys(dtStartFilter).length > 0) {
    where.dtStart = dtStartFilter;
  }
  if (calendarIds) {
    where.calendarId = { in: calendarIds };
  }

  const events = await prisma.calendarEvent.findMany({
    where,
    orderBy: { dtStart: "asc" },
    take: 500,
  });

  const icsContent = generateICSBulk(
    events.map((e) => ({
      uid: e.uid,
      summary: e.summary,
      description: e.description ?? null,
      location: e.location ?? null,
      dtStart: e.dtStart,
      dtEnd: e.dtEnd ?? null,
      allDay: e.allDay,
      timeZone: e.timeZone ?? null,
      recurrenceRule: e.recurrenceRule ?? null,
      status: e.status ?? null,
      transparency: e.transparency ?? null,
    })),
    `${await getWorkspaceName()} Calendar Export`,
  );

  return new NextResponse(icsContent, {
    headers: {
      "Content-Type": "text/calendar",
      "Content-Disposition": 'attachment; filename="calendar-export.ics"',
    },
  });
}
