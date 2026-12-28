import { NextResponse } from "next/server";
import { CALENDAR_ACCOUNT_SELECT, serializeCalendarAccount } from "@/lib/calendar/account-summary";
import { withCalendarAccountOwner } from "@/lib/calendar/route";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { definedFields } from "@/lib/calendar/update-fields";

/**
 * GET /api/calendar/accounts/:accountId. Get account details
 */
export const GET = withCalendarAccountOwner<{ accountId: string }>(async ({ accountId }) => {
  const account = await prisma.calendarAccount.findUnique({
    where: { id: accountId },
    select: CALENDAR_ACCOUNT_SELECT,
  });

  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ account: serializeCalendarAccount(account) });
});

/**
 * PATCH /api/calendar/accounts/:accountId. Update a calendar account
 */
export const PATCH = withCalendarAccountOwner<{ accountId: string }>(
  async ({ request, accountId }) => {
    const body = await request.json();
    const updateData = definedFields(body, ["name", "enabled"]);

    if (body.password) {
      updateData.encryptedPassword = encrypt(body.password);
    }

    const updated = await prisma.calendarAccount.update({
      where: { id: accountId },
      data: updateData,
    });

    return NextResponse.json({
      account: {
        id: updated.id,
        name: updated.name,
        enabled: updated.enabled,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  },
);

/**
 * DELETE /api/calendar/accounts/:accountId. Delete a calendar account
 */
export const DELETE = withCalendarAccountOwner<{ accountId: string }>(async ({ accountId }) => {
  await prisma.calendarAccount.delete({
    where: { id: accountId },
  });

  return NextResponse.json({ ok: true });
});
