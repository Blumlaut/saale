/**
 * Storing a user message's text: null bytes stripped and the length capped, so
 * every message the API writes obeys the same bounds.
 */

/** Furthest a user message may run. */
export const MAX_USER_MESSAGE_CHARS = 100_000;

/** Text as it is stored. */
export function sanitizeMessageText(content: string): string {
  return content.replace(/\0/g, "").slice(0, MAX_USER_MESSAGE_CHARS);
}

/** A required message body, or null when it carries no text at all. */
export function requiredMessageText(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return sanitizeMessageText(value);
}
