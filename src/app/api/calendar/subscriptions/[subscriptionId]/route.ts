import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { syncSubscription } from "@/lib/calendar/subscription-sync";
import { subscriptionUrlRefusal, withCalendarSubscriptionOwner } from "@/lib/calendar/route";
import { definedFields } from "@/lib/calendar/update-fields";

/**
 * PATCH /api/calendar/subscriptions/:id. Update a subscription
 */
export const PATCH = withCalendarSubscriptionOwner(async ({ request, subscriptionId }) => {
  const body = await request.json();
  if (body.url !== undefined) {
    const refusal = await subscriptionUrlRefusal(body.url);
    if (refusal) return refusal;
  }
  const updateData = definedFields(body, ["name", "url", "enabled", "username"]);

  if (body.password) {
    updateData.password = encrypt(body.password);
  }

  const updated = await prisma.calendarSubscription.update({
    where: { id: subscriptionId },
    data: updateData,
  });

  return NextResponse.json({
    subscription: {
      id: updated.id,
      name: updated.name,
      url: updated.url,
      enabled: updated.enabled,
      updatedAt: updated.updatedAt.toISOString(),
    },
  });
});

/**
 * POST /api/calendar/subscriptions/:id/sync. Trigger immediate sync
 */
export const POST = withCalendarSubscriptionOwner(async ({ subscriptionId, userId }) => {
  const result = await syncSubscription(subscriptionId, userId);

  return NextResponse.json({
    sync: {
      eventsCreated: result.eventsCreated,
      eventsUpdated: result.eventsUpdated,
      eventsDeleted: result.eventsDeleted,
      error: result.error,
      parsedEvents: result.parsedEvents ?? null,
    },
  });
});

/**
 * DELETE /api/calendar/subscriptions/:id. Delete a subscription
 */
export const DELETE = withCalendarSubscriptionOwner(async ({ subscriptionId, subscription }) => {
  await prisma.calendarSubscription.delete({
    where: { id: subscriptionId },
  });

  // Also delete events from this subscription
  await prisma.calendarEvent.deleteMany({
    where: {
      calendarId: subscription.calendarId,
      source: "subscription",
    },
  });

  return NextResponse.json({ ok: true });
});
