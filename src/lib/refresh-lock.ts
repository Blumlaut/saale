/**
 * One holder for a rotating refresh token.
 *
 * Refresh tokens are single use: two refreshes of the same grant that both send
 * the old token spend it twice, and the server refuses the loser for a token
 * that is already gone. Redis holds the lock so only one process reaches the
 * authorization server, and an in-process queue still serializes them when
 * Redis cannot be reached.
 */

import { randomUUID } from "node:crypto";
import { getRedis } from "@/lib/redis";

/**
 * How long a refresh lock lives. Every authorization-server request is bounded
 * well below it, so a refresh finishes before its lock expires; a killed holder
 * leaves the lock behind for one TTL at most.
 */
export const REFRESH_LOCK_TTL_MS = 45_000;

/** How long to wait for another process's refresh to land its token. */
export const REFRESH_LOCK_WAIT_MS = 15_000;
export const REFRESH_LOCK_RETRY_MS = 100;

/** The holder is taking longer than the wait, so the caller leaves it to them. */
export class RefreshLockBusyError extends Error {
  constructor() {
    super("Another process is refreshing this token");
    this.name = "RefreshLockBusyError";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Refreshes already running in this process, by key.
 *
 * Redis is the lock across instances; when it cannot be reached, this one still
 * keeps one process from refreshing the same grant twice, which is the case a
 * single Saale instance hits most.
 */
const localLocks = new Map<string, Promise<unknown>>();

function withLocalLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = localLocks.get(key) ?? Promise.resolve();
  const run = previous.then(fn);
  const queued = run.catch(() => undefined);
  localLocks.set(key, queued);
  return run.finally(() => {
    // A later waiter replaces the entry; the last one takes it out.
    if (localLocks.get(key) === queued) localLocks.delete(key);
  });
}

/**
 * Run `fn` while no other process refreshes the token `key` stands for.
 *
 * A caller that cannot take the lock within the wait throws
 * `RefreshLockBusyError` and leaves the refresh to the holder instead of racing
 * it.
 */
export async function withRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const token = randomUUID();
  const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
  let redis: ReturnType<typeof getRedis>;
  let held = false;

  try {
    redis = getRedis();
    while (Date.now() < deadline) {
      if ((await redis.set(key, token, "PX", REFRESH_LOCK_TTL_MS, "NX")) === "OK") {
        held = true;
        break;
      }
      await delay(REFRESH_LOCK_RETRY_MS);
    }
  } catch (err) {
    console.error(`Failed to take the refresh lock ${key}:`, err);
    return withLocalLock(key, fn);
  }

  if (!held) throw new RefreshLockBusyError();

  try {
    return await fn();
  } finally {
    await redis
      .eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token,
      )
      .catch((err) => console.error(`Failed to release the refresh lock ${key}:`, err));
  }
}
