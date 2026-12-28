import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/auth";
import { discoverCalendars } from "@/lib/calendar/caldav";
import { upsertRemoteCalendar } from "@/lib/calendar/remote-calendars";
import { withCalendarAccountOwner } from "@/lib/calendar/route";

/**
 * POST /api/calendar/accounts/:accountId/discover. Discover remote calendars
 */
export const POST = withCalendarAccountOwner<{ accountId: string }>(async ({ accountId }) => {
  try {
    const remoteCalendars = await discoverCalendars(accountId);

    // Upsert discovered calendars
    const calendars = await Promise.all(
      remoteCalendars.map((remoteCal) =>
        upsertRemoteCalendar(accountId, remoteCal, { includeSyncToken: true }),
      ),
    );

    return NextResponse.json({
      calendars: calendars.map((c) => ({
        id: c.id,
        remoteId: c.remoteId,
        name: c.name,
        color: c.color,
        enabled: c.enabled,
      })),
    });
  } catch (err) {
    return NextResponse.json({ error: sanitizeError(err) }, { status: 502 });
  }
});
