import type { DAVCalendar } from "tsdav";
import { prisma } from "@/lib/db";
import { newId } from "@/lib/ids";

interface UpsertRemoteCalendarOptions {
  /** Also persist the sync token the server reported. */
  includeSyncToken?: boolean;
}

/** Save a remote calendar under its account, keyed by the server URL. */
export function upsertRemoteCalendar(
  accountId: string,
  remoteCal: DAVCalendar,
  { includeSyncToken = false }: UpsertRemoteCalendarOptions = {},
) {
  const remoteId = remoteCal.url || "";
  const fields = {
    name: (remoteCal.displayName as string) || remoteCal.url || "Unnamed",
    color: remoteCal.calendarColor ?? null,
    description: remoteCal.description ?? null,
    ctag: remoteCal.ctag ?? null,
    ...(includeSyncToken ? { syncToken: remoteCal.syncToken ?? null } : {}),
  };

  return prisma.calendar.upsert({
    where: { accountId_remoteId: { accountId, remoteId } },
    update: fields,
    create: { id: newId(), accountId, remoteId, ...fields },
  });
}
