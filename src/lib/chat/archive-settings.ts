/**
 * How long a chat stays live, and how long an archived one is kept.
 *
 * Client-safe on purpose: the settings pages show the window an account ends up
 * with, and the sweep that enforces it reads the same two functions.
 */

/** Idle days before a chat archives itself, when nobody said otherwise. */
export const DEFAULT_AUTO_ARCHIVE_DAYS = 30;

/** Upper bound for the idle window: a year is already "never" in practice. */
export const MAX_AUTO_ARCHIVE_DAYS = 365;

/** Upper bound for a retention window, as good as forever. */
export const MAX_RETENTION_DAYS = 3650;

/** A stored idle window, brought back into range. 0 turns archiving off. */
export function clampAutoArchiveDays(value: unknown): number {
  if (value === null || value === undefined) return DEFAULT_AUTO_ARCHIVE_DAYS;
  const days = Math.round(Number(value));
  if (!Number.isFinite(days)) return DEFAULT_AUTO_ARCHIVE_DAYS;
  return Math.min(Math.max(days, 0), MAX_AUTO_ARCHIVE_DAYS);
}

/** A stored retention window, brought back into range. 0 means "follow the instance". */
export function clampRetentionDays(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const days = Math.round(Number(value));
  if (!Number.isFinite(days)) return 0;
  return Math.min(Math.max(days, 0), MAX_RETENTION_DAYS);
}

/**
 * The window an account actually gets, in days. 0 keeps archived chats forever.
 *
 * An account may shorten the instance's window, never stretch it; 0 of its own
 * follows the instance, and an instance window of 0 leaves the choice to the
 * account.
 */
export function resolveRetentionDays(account: number, instance: number): number {
  const own = clampRetentionDays(account);
  const ceiling = clampRetentionDays(instance);
  if (own === 0) return ceiling;
  return ceiling === 0 ? own : Math.min(own, ceiling);
}

/** A window in words, for a settings row or a list subtitle. */
export function retentionLabel(days: number): string {
  if (days <= 0) return "Kept forever";
  return days === 1 ? "Deleted after 1 day" : `Deleted after ${days} days`;
}
