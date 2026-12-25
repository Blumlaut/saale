/**
 * Redis-backed SSE event buffer with monotonically increasing event IDs.
 *
 * Uses Redis sorted sets (ZADD) keyed by event ID for efficient range queries.
 * Supports the SSE spec's Last-Event-ID reconnection mechanism.
 */

import type { Redis } from "ioredis";
import { getRedis } from "@/lib/redis";

const BUFFER_KEY_PREFIX = "chat:sse:buf:";
const COUNTER_KEY_SUFFIX = ":counter";
// 30 minutes. replays must survive long tool executions and reconnect
// gaps (matches the agent pool's idle-eviction window).
const BUFFER_TTL_SECONDS = 30 * 60;
// The event-ID counter must outlive ANY idle stretch inside a generation: a
// tool call can legitimately run for many minutes without emitting a single
// event. If the counter expired mid-generation, IDs would restart at 1 and
// clients holding a higher Last-Event-ID would silently skip every new event
// (see sse-dispatcher). the stream looks dead while Pi is still working.
// 24h is far beyond any realistic tool run, and the TTL is refreshed on every
// event so abandoned sessions still clean themselves up.
const COUNTER_TTL_SECONDS = 24 * 60 * 60;
const BUFFER_MAX_SIZE = 500; // enough for tool-heavy workloads

/**
 * Events whose payload is the turn's CUMULATIVE text (the full text so far,
 * re-sent with every token). Live clients receive every one of them via
 * pub/sub; the buffer exists only for reconnect replay, and a replaying
 * client applies cumulative text, so one buffered snapshot per second is
 * enough to land it within a second of where the live stream was.
 *
 * Without this, a long answer buffers hundreds of ever-larger copies of the
 * same text. O(n²) bytes in Redis and in every JSON.stringify per turn.
 */
const CUMULATIVE_EVENTS = new Set(["token", "thinking"]);
const CUMULATIVE_BUFFER_INTERVAL_MS = 1000;

/** Last time a cumulative snapshot was buffered, per session (throttle state). */
const lastCumulativeBufferedAt = new Map<string, number>();
/** Bound the throttle map: sessions are never explicitly removed from it. */
const MAX_THROTTLE_TRACKED_SESSIONS = 1000;

function shouldSkipCumulativeSnapshot(sessionId: string, event: string): boolean {
  if (!CUMULATIVE_EVENTS.has(event)) return false;

  const now = Date.now();
  const last = lastCumulativeBufferedAt.get(sessionId);
  if (last !== undefined && now - last < CUMULATIVE_BUFFER_INTERVAL_MS) return true;

  // Re-insert rather than overwrite so the map's insertion order is recency
  // order, which makes the eviction below the least recently buffered session.
  // Both operations are O(1): the hot path must not scan the map per token.
  // Evicting a session only costs it one unthrottled snapshot, never
  // correctness: `turn_end` always carries the full text.
  lastCumulativeBufferedAt.delete(sessionId);
  lastCumulativeBufferedAt.set(sessionId, now);
  if (lastCumulativeBufferedAt.size > MAX_THROTTLE_TRACKED_SESSIONS) {
    const oldest = lastCumulativeBufferedAt.keys().next();
    if (!oldest.done) lastCumulativeBufferedAt.delete(oldest.value);
  }
  return false;
}

/**
 * Shape of a buffered event stored in Redis.
 */
export interface BufferedEvent {
  id: number;
  event: string;
  data: unknown;
}

/**
 * What the write script does with the event: `store` keeps it for replay as
 * well, `live` announces it without a buffer entry, `notice` skips the event ID
 * too.
 */
const MODE_STORE = "store";
const MODE_LIVE = "live";
const MODE_NOTICE = "notice";
type EventWriteMode = typeof MODE_STORE | typeof MODE_LIVE | typeof MODE_NOTICE;

/**
 * Everything one stream event writes, as a single Redis script: the next event
 * ID, the replay buffer entry, and the publish to the session's channel.
 *
 * The buffer entry lands before any subscriber sees the message, so a client
 * connecting mid-event never replays an event it also got live.
 *
 * The payload arrives in two halves and the script splices the ID between them:
 * the JSON is serialized once by the publisher.
 *
 * KEYS: 1 event-ID counter, 2 the sorted-set buffer.
 * ARGV: 1 mode (`store`, `live`, `notice`), 2 payload head, 3 payload tail,
 * 4 buffer cap, 5 buffer TTL seconds, 6 counter TTL seconds, 7 channel.
 */
const WRITE_EVENT_LUA = `
local mode = ARGV[1]

local id = -1
if mode ~= '${MODE_NOTICE}' then
  id = redis.call('INCR', KEYS[1])
  redis.call('EXPIRE', KEYS[1], ARGV[6])
end

local payload = ARGV[2] .. id .. ARGV[3]

if mode == '${MODE_STORE}' then
  redis.call('ZADD', KEYS[2], id, payload)
  redis.call('ZREMRANGEBYRANK', KEYS[2], 0, -(tonumber(ARGV[4]) + 1))
  redis.call('EXPIRE', KEYS[2], ARGV[5])
end

redis.call('PUBLISH', ARGV[7], payload)
return id
`;

/** The payload's halves: `{"id":` + id + `,"event":"...","data":...}`. */
const PAYLOAD_HEAD = '{"id":';

const WRITE_EVENT_COMMAND = "writeSessionEvent";

/** The script registered on the shared client by {@link eventWriter}. */
interface SessionEventRedis extends Redis {
  writeSessionEvent(
    counterKey: string,
    bufferKey: string,
    mode: EventWriteMode,
    payloadHead: string,
    payloadTail: string,
    bufferMaxSize: string,
    bufferTtlSeconds: string,
    counterTtlSeconds: string,
    channel: string,
  ): Promise<number>;
}

/** Clients the script is already registered on (a restart makes a new one). */
const scriptedClients = new WeakSet<Redis>();

function eventWriter(): SessionEventRedis {
  const redis = getRedis();
  if (!scriptedClients.has(redis)) {
    // ioredis runs the script once by its source and EVALSHA after that.
    redis.defineCommand(WRITE_EVENT_COMMAND, { numberOfKeys: 2, lua: WRITE_EVENT_LUA });
    scriptedClients.add(redis);
  }
  return redis as SessionEventRedis;
}

export interface SessionEventWrite {
  sessionId: string;
  event: string;
  data: unknown;
  /** Channel the event is published to. */
  channel: string;
  /** Announce the event without an ID or a buffer entry (a live-only notice). */
  notice?: boolean;
}

/**
 * Record an event in the session's buffer and announce it on its channel, in
 * one Redis round trip.
 *
 * Returns the event ID, or -1 for a notice.
 *
 * Cumulative text snapshots are buffered at most once per second (see
 * CUMULATIVE_EVENTS): they still get an ID and still go to every live client,
 * only the replay copy is throttled.
 */
export async function writeSessionEvent(write: SessionEventWrite): Promise<number> {
  const mode: EventWriteMode = write.notice
    ? MODE_NOTICE
    : shouldSkipCumulativeSnapshot(write.sessionId, write.event)
      ? MODE_LIVE
      : MODE_STORE;
  const dataJson = JSON.stringify(write.data) ?? "null";

  return eventWriter().writeSessionEvent(
    `${BUFFER_KEY_PREFIX}${write.sessionId}${COUNTER_KEY_SUFFIX}`,
    `${BUFFER_KEY_PREFIX}${write.sessionId}`,
    mode,
    PAYLOAD_HEAD,
    `,"event":${JSON.stringify(write.event)},"data":${dataJson}}`,
    String(BUFFER_MAX_SIZE),
    String(BUFFER_TTL_SECONDS),
    String(COUNTER_TTL_SECONDS),
    write.channel,
  );
}

/**
 * Event names that end a run. a client settles on them.
 */
const TERMINAL_EVENT_NAMES = new Set(["done", "error"]);

/** Whether a buffered event ends a run (its clients settle on it). */
export function isTerminalBufferedEvent(event: BufferedEvent): boolean {
  return TERMINAL_EVENT_NAMES.has(event.event);
}

/**
 * The part of a buffer that belongs to the run still in flight.
 *
 * Everything up to and including the last terminal event is a run that already
 * ended, and replaying it is what made a freshly opened chat flicker: the
 * client rebuilt a reply that was already on screen from the DB, token by
 * token and card by card, and then dropped the rebuild on the `done` that
 * follows. A finished run settles its clients from the stream's own decision
 * instead (see `decideStreamAction` and the stream route), so its events are
 * never replayed.
 *
 * A buffer normally holds one run (it is cleared when the next one starts), so
 * this is either the whole buffer or nothing.
 */
export function liveRunEvents(events: readonly BufferedEvent[]): BufferedEvent[] {
  let start = 0;
  events.forEach((event, index) => {
    if (isTerminalBufferedEvent(event)) start = index + 1;
  });
  return events.slice(start);
}

/**
 * The buffered events of the live run, with ID greater than lastEventId.
 *
 * The replay a connecting client gets: only what is still being written. See
 * `liveRunEvents` for why a finished run is skipped.
 */
export async function getLiveRunEvents(
  sessionId: string,
  lastEventId: number,
): Promise<BufferedEvent[]> {
  return liveRunEvents(await getBufferedEvents(sessionId, lastEventId));
}

/**
 * Get all buffered events with ID greater than lastEventId.
 * Returns events in order (oldest first).
 */
export async function getBufferedEvents(
  sessionId: string,
  lastEventId: number,
): Promise<BufferedEvent[]> {
  try {
    const redis = getRedis();
    const bufKey = `${BUFFER_KEY_PREFIX}${sessionId}`;

    // Get all entries with score > lastEventId (values only, no scores needed)
    const rawEvents = await redis.zrangebyscore(bufKey, lastEventId + 1, "+inf");

    // zrangebyscore returns [value1, value2, ...] in score order (ascending = oldest first)
    const results: BufferedEvent[] = [];
    for (const raw of rawEvents) {
      if (typeof raw === "string") {
        try {
          results.push(JSON.parse(raw) as BufferedEvent);
        } catch {
          // Skip malformed entries
        }
      }
    }

    return results;
  } catch (err) {
    console.error("Failed to read SSE buffer:", err);
    return [];
  }
}

/**
 * Get the most recently buffered event, or null when nothing is buffered.
 *
 * Used as a cheap liveness/state probe by recovery paths (the stream route's
 * stale-generation supervisor) that only care whether the newest event ended a
 * run. not about the backlog behind it.
 */
export async function getLastBufferedEvent(sessionId: string): Promise<BufferedEvent | null> {
  try {
    const redis = getRedis();
    const raw = await redis.zrange(`${BUFFER_KEY_PREFIX}${sessionId}`, -1, "-1");
    if (!raw.length) return null;
    const value = raw[0];
    if (typeof value !== "string") return null;
    return JSON.parse(value) as BufferedEvent;
  } catch (err) {
    console.error("Failed to read the last SSE buffer event:", err);
    return null;
  }
}

/**
 * Clear the buffered events for a session (called when a new generation starts).
 *
 * The event-ID counter is deliberately NOT reset. Event IDs must stay
 * monotonically increasing across generations so that clients reconnecting
 * with a `Last-Event-ID` from a previous generation keep receiving new events
 * (new events always have higher IDs than anything the client has seen).
 */
export async function clearBuffer(sessionId: string): Promise<void> {
  try {
    const redis = getRedis();
    const bufKey = `${BUFFER_KEY_PREFIX}${sessionId}`;
    // Also forget the throttle state: a generation that starts within a second
    // of the last buffered token of the previous one must still get its first
    // snapshot into the (now empty) buffer, or a client reconnecting early
    // replays nothing until the next one.
    lastCumulativeBufferedAt.delete(sessionId);
    await redis.del(bufKey);
  } catch (err) {
    console.error("Failed to clear SSE buffer:", err);
  }
}
