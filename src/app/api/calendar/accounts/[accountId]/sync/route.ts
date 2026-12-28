import { NextResponse } from "next/server";
import { withCalendarAccountOwner } from "@/lib/calendar/route";
import { syncCalendarAccount } from "@/lib/calendar/sync";

/**
 * POST /api/calendar/accounts/:accountId/sync. Trigger immediate sync
 */
export const POST = withCalendarAccountOwner<{ accountId: string }>(
  async ({ accountId, account }) => {
    // Local accounts don't have remote sync
    if (account.accountType === "local") {
      return NextResponse.json({
        sync: {
          calendarsSynced: 0,
          eventsCreated: 0,
          eventsUpdated: 0,
          eventsDeleted: 0,
          errors: [],
        },
      });
    }

    const result = await syncCalendarAccount(accountId);

    return NextResponse.json({
      sync: {
        calendarsSynced: result.calendarsSynced,
        eventsCreated: result.eventsCreated,
        eventsUpdated: result.eventsUpdated,
        eventsDeleted: result.eventsDeleted,
        errors: result.errors,
      },
    });
  },
);
