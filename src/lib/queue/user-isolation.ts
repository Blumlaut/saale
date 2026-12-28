import { prisma } from "@/lib/db";

interface AccountModel {
  findMany(args: {
    where: { userId: string; enabled: boolean };
    select: { id: true };
  }): Promise<Array<{ id: string }>>;
}

/** Which account table a job's account filter reads. */
export type AccountKind = "email" | "calendar";

/**
 * Resolve this user's enabled account IDs for a kind (user isolation).
 * Optionally validates that a specific accountId belongs to the user.
 */
export async function resolveUserAccountIds(
  kind: AccountKind,
  userId: string,
  accountId?: string,
): Promise<string[]> {
  const model: AccountModel = kind === "email" ? prisma.emailAccount : prisma.calendarAccount;

  const accounts = await model.findMany({
    where: { userId, enabled: true },
    select: { id: true },
  });
  const ids = accounts.map((a: { id: string }) => a.id);

  if (accountId && !ids.includes(accountId)) {
    throw new Error(`Account ${accountId} not found`);
  }

  return ids;
}
