import { prisma } from "@/lib/db";

/** A calendar owned by the user, or null. */
export function findOwnedCalendar(userId: string, calendarId: string) {
  return prisma.calendar.findFirst({
    where: { id: calendarId, account: { userId } },
  });
}

/** The user's oldest enabled calendar, the default target for new events. */
export function findDefaultCalendar(userId: string) {
  return prisma.calendar.findFirst({
    where: { account: { userId }, enabled: true },
    orderBy: { createdAt: "asc" },
  });
}
