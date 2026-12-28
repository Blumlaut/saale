/**
 * Plumbing shared by the calendar API routes: confirming the caller owns the
 * account or event the URL names before the route body runs.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { CalendarAccount, CalendarEvent, Prisma } from "@prisma/client";
import { requireCalendarAccountOwner, requireCalendarEventOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";

interface RouteContext<P> {
  request: NextRequest;
  params: P;
}

interface CalendarAccountContext<P> extends RouteContext<P> {
  accountId: string;
  account: CalendarAccount;
}

interface CalendarEventContext<P> extends RouteContext<P> {
  eventId: string;
  event: CalendarEvent;
  /** The calendar holding the event, with the account a push through it signs in as. */
  calendar: Prisma.CalendarGetPayload<{ include: { account: true } }>;
}

/** Run a calendar account route after proving the caller owns the one in the URL. */
export function withCalendarAccountOwner<P extends { accountId: string } = { accountId: string }>(
  handler: (context: CalendarAccountContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireCalendarAccountOwner(params.accountId);
    if (!authResult.ok) return authResult.response;

    return handler({ request, params, accountId: params.accountId, account: authResult.account });
  };
}

/**
 * Run an event route after proving the caller owns the event in the URL, with
 * the calendar and account a CalDAV push goes to.
 */
export function withOwnedEventCalendar<P extends { eventId: string } = { eventId: string }>(
  handler: (context: CalendarEventContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireCalendarEventOwner(params.eventId);
    if (!authResult.ok) return authResult.response;

    const calendar = await prisma.calendar.findUnique({
      where: { id: authResult.event.calendarId },
      include: { account: true },
    });
    if (!calendar) return NextResponse.json({ error: "Not found" }, { status: 404 });

    return handler({ request, params, eventId: params.eventId, event: authResult.event, calendar });
  };
}
