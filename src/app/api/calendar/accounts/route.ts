import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { CALENDAR_ACCOUNT_SELECT, serializeCalendarAccount } from "@/lib/calendar/account-summary";
import { discoverCalendars } from "@/lib/calendar/caldav";
import { syncCalendarAccount } from "@/lib/calendar/sync";
import { upsertRemoteCalendar } from "@/lib/calendar/remote-calendars";
import { newId } from "@/lib/ids";

/**
 * GET /api/calendar/accounts. List user's CalDAV accounts with their calendars
 */
export const GET = withSession(async ({ userId }) => {
  const accounts = await prisma.calendarAccount.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: CALENDAR_ACCOUNT_SELECT,
  });

  return NextResponse.json({
    accounts: accounts.map(serializeCalendarAccount),
  });
});

/**
 * POST /api/calendar/accounts. Create a new CalDAV account
 */
export const POST = withSession(async ({ request, userId }) => {
  const body = await request.json();
  const { name, serverUrl, username, password, authMethod } = body;

  if (!name || !serverUrl || !username || !password) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  const encryptedPassword = encrypt(password);

  const account = await prisma.calendarAccount.create({
    data: {
      id: newId(),
      userId,
      name,
      serverUrl,
      username,
      encryptedPassword,
      authMethod: authMethod ?? "basic",
      enabled: true,
    },
  });

  // Trigger discovery + initial sync in background
  (async () => {
    try {
      const remoteCalendars = await discoverCalendars(account.id);

      // Save discovered calendars
      for (const remoteCal of remoteCalendars) {
        await upsertRemoteCalendar(account.id, remoteCal);
      }

      // Initial sync
      await syncCalendarAccount(account.id);
    } catch (err) {
      console.error("Failed to discover or sync calendar account:", err);
    }
  })();

  return NextResponse.json({
    account: {
      id: account.id,
      name: account.name,
      enabled: account.enabled,
      createdAt: account.createdAt.toISOString(),
    },
  });
});
