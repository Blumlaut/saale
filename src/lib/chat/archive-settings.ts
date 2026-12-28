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

/** A stored number of days, rounded and brought into range. */
function clampDays(value: unknown, fallback: number, max: number): number {
  if (value === null || value === undefined) return fallback;
  const days = Math.round(Number(value));
  if (!Number.isFinite(days)) return fallback;
  return Math.min(Math.max(days, 0), max);
}

/** A stored idle window, brought back into range. 0 turns archiving off. */
export function clampAutoArchiveDays(value: unknown): number {
  return clampDays(value, DEFAULT_AUTO_ARCHIVE_DAYS, MAX_AUTO_ARCHIVE_DAYS);
}

/** A stored retention window, brought back into range. 0 means "follow the instance". */
export function clampRetentionDays(value: unknown): number {
  return clampDays(value, 0, MAX_RETENTION_DAYS);
}

/**
 * An account's own window, cut down to the instance's.
 *
 * A 0 stays a 0: the account follows the instance instead of naming a number,
 * which is what keeps it on a window the admin raises later.
 */
export function clampToInstanceWindow(own: number, instance: number): number {
  const days = clampRetentionDays(own);
  const ceiling = clampRetentionDays(instance);
  if (days === 0 || ceiling === 0) return days;
  return Math.min(days, ceiling);
}

/**
 * The window an account gets, in days. 0 keeps archived chats forever.
 *
 * An account may pick a window shorter than the instance's. Its own 0 follows
 * the instance, and an instance window of 0 leaves the choice to the account.
 */
export function resolveRetentionDays(account: number, instance: number): number {
  const own = clampToInstanceWindow(account, instance);
  return own === 0 ? clampRetentionDays(instance) : own;
}
