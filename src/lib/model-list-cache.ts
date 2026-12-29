/**
 * The model list, fetched once for however many pickers ask for it.
 *
 * A settings page carries a dozen model pickers, and every one of them asks
 * the API for the same list; each ask makes the server rebuild the whole model
 * runtime. Requests in flight are shared, and an answer is kept briefly, so a
 * page of pickers costs one call instead of a dozen.
 *
 * Anything that changes the list calls `invalidateModelLists()` after its
 * write, so the next ask goes to the server again.
 */

import { fetchJson } from "@/lib/http";

/** How long a fetched list stays usable before the next ask refetches it. */
const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  fetchedAt: number;
  value: unknown;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

/** Bumped on invalidate, so a request that started before it never caches. */
let generation = 0;

/**
 * The model list one endpoint serves, shared by every picker on the page.
 */
export function fetchModelList<T>(url: string): Promise<T> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return Promise.resolve(hit.value as T);
  }

  const pending = inflight.get(url);
  if (pending) return pending as Promise<T>;

  const startedAt = generation;
  const request = fetchJson<T>(url).then(
    (value) => {
      if (inflight.get(url) === request) inflight.delete(url);
      // A request that started before an invalidate answers its caller, but
      // never fills the cache: the list may have changed while it was out.
      if (startedAt === generation) {
        const now = Date.now();
        for (const [key, entry] of cache) {
          if (now - entry.fetchedAt >= CACHE_TTL_MS) cache.delete(key);
        }
        cache.set(url, { fetchedAt: now, value });
      }
      return value;
    },
    (err: unknown) => {
      if (inflight.get(url) === request) inflight.delete(url);
      throw err;
    },
  );
  inflight.set(url, request);
  return request;
}

/**
 * Drop the fetched lists, so the next ask goes to the server.
 *
 * Call after anything that changes the list: a capability toggle, a provider
 * change, a saved limit. Requests already in flight keep answering their
 * callers, and anything asking afterwards starts its own.
 */
export function invalidateModelLists(): void {
  generation += 1;
  cache.clear();
  inflight.clear();
}
