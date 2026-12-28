/**
 * A per-chat record kept in Redis with an expiry.
 *
 * The provisioning step and the setup failure are both written by whichever
 * process ran the build and read by every open panel: one JSON value under a
 * prefix, dropped once it stops applying. Redis being away must not fail the
 * work that records it, so every call logs and carries on.
 */

import { getRedis } from "@/lib/redis";

/** The key a chat's record is stored under. */
function recordKey(prefix: string, sessionId: string): string {
  return `${prefix}${sessionId}`;
}

/** Store `value` as JSON under the prefix, expiring after `ttlSeconds`. */
export async function writeChatRecord(options: {
  prefix: string;
  sessionId: string;
  value: unknown;
  ttlSeconds: number;
  /** The record's name in a log line, e.g. "provisioning step". */
  label: string;
}): Promise<void> {
  const { prefix, sessionId, value, ttlSeconds, label } = options;
  try {
    await getRedis().set(recordKey(prefix, sessionId), JSON.stringify(value), "EX", ttlSeconds);
  } catch (err) {
    console.error(`Failed to record the ${label} for ${sessionId}:`, err);
  }
}

/** The record's stored JSON, or null when there is none. */
export async function readChatRecord(
  prefix: string,
  sessionId: string,
  label: string,
): Promise<string | null> {
  try {
    return await getRedis().get(recordKey(prefix, sessionId));
  } catch (err) {
    console.error(`Failed to read the ${label} for ${sessionId}:`, err);
    return null;
  }
}

/** Drop the record, once it no longer describes anything. */
export async function clearChatRecord(
  prefix: string,
  sessionId: string,
  label: string,
): Promise<void> {
  try {
    await getRedis().del(recordKey(prefix, sessionId));
  } catch (err) {
    console.error(`Failed to clear the ${label} for ${sessionId}:`, err);
  }
}

/**
 * A stored record read back through `validate`, or null when the text is not
 * one this version can use.
 */
export function parseChatRecord<T>(
  raw: string | null,
  label: string,
  validate: (value: Record<string, unknown>) => T | null,
): T | null {
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(`Ignoring an unreadable ${label}:`, err);
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  return validate(parsed as Record<string, unknown>);
}
