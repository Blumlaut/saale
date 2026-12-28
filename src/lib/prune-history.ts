/**
 * Keeping a per-run history table bounded.
 *
 * A job run and an automation tick both write a row per execution and keep only
 * the newest ones. The cutoff is an age, not the ids read: a row written after
 * the read is newer than the oldest kept one and must survive.
 */

/** A table whose rows share one owner key and a creation time. */
interface HistoryTable<Where> {
  findMany(args: {
    where: Where;
    orderBy: { createdAt: "desc" };
    take: number;
    select: { id: true; createdAt: true };
  }): Promise<Array<{ id: string; createdAt: Date }>>;
  deleteMany(args: { where: Where & { createdAt: { lt: Date } } }): Promise<unknown>;
}

/** Drop every row the owner has before the newest `limit`. */
export async function pruneHistory<Where>(options: {
  table: HistoryTable<Where>;
  where: Where;
  limit: number;
}): Promise<void> {
  const keep = await options.table.findMany({
    where: options.where,
    orderBy: { createdAt: "desc" },
    take: options.limit,
    select: { id: true, createdAt: true },
  });

  if (keep.length < options.limit) return;

  const oldestKept = keep[keep.length - 1]!;
  await options.table.deleteMany({
    where: { ...options.where, createdAt: { lt: oldestKept.createdAt } },
  });
}
