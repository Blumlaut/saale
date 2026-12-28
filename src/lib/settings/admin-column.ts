/**
 * One column of the instance settings row.
 *
 * The policy readers each act on a single column, so they ask for that column
 * and carry the value an unconfigured instance means.
 */

import { prisma } from "@/lib/db";
import type { AdminSettings, Prisma } from "@prisma/client";

/** The column's value, or `fallback` when no admin has saved the instance yet. */
export async function readAdminColumn<K extends keyof AdminSettings>(
  column: K,
  fallback: AdminSettings[K],
): Promise<AdminSettings[K]> {
  const row = await prisma.adminSettings.findUnique({
    where: { id: "global" },
    select: { [column]: true } as Prisma.AdminSettingsSelect,
  });
  return row?.[column] ?? fallback;
}
