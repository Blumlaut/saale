/**
 * Plumbing shared by the calendar API routes: confirming the caller owns the
 * account or event the URL names before the route body runs.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { CalendarAccount, CalendarEvent, CalendarSubscription, Prisma } from "@prisma/client";
import {
  requireCalendarAccountOwner,
  requireCalendarEventOwner,
  requireCalendarSubscriptionOwner,
} from "@/lib/auth";
import { prisma } from "@/lib/db";
import { assertPublicUrl, SsrfBlockedError } from "@/lib/web/ssrf";

interface RouteContext<P> {
  request: NextRequest;
  params: P;
}

interface CalendarAccountContext<P> extends RouteContext<P> {
  accountId: string;
  account: CalendarAccount;
}

interface CalendarSubscriptionContext<P> extends RouteContext<P> {
  subscriptionId: string;
  userId: string;
  subscription: CalendarSubscription;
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
 * Run a subscription route after proving the caller owns the one in the URL.
 */
export function withCalendarSubscriptionOwner<
  P extends { subscriptionId: string } = { subscriptionId: string },
>(
  handler: (context: CalendarSubscriptionContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireCalendarSubscriptionOwner(params.subscriptionId);
    if (!authResult.ok) return authResult.response;

    return handler({
      request,
      params,
      subscriptionId: params.subscriptionId,
      userId: authResult.userId,
      subscription: authResult.subscription,
    });
  };
}

/** The 400 a subscription URL off the public web earns, or null when it may be fetched. */
export async function subscriptionUrlRefusal(url: string): Promise<NextResponse | null> {
  try {
    await assertPublicUrl(url);
    return null;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof SsrfBlockedError ? err.message : "Invalid subscription URL" },
      { status: 400 },
    );
  }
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
