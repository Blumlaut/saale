import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── Redis mocks ────────────────────────────────────────────────────────────
//
// `writeSessionEvent` is a Lua script, so the mock records the call the buffer
// hands the client (its KEYS and ARGV) and the client's other commands.

interface ScriptCall {
  keys: string[];
  args: string[];
}

const scriptCalls: ScriptCall[] = [];
let nextId = 1;

const mockScript = vi.fn((...call: string[]) => {
  scriptCalls.push({ keys: call.slice(0, 2), args: call.slice(2) });
  return Promise.resolve(call[2] === "notice" ? -1 : nextId++);
});
const mockRedisZrangebyscore = vi.fn().mockResolvedValue([]);
const mockRedisDel = vi.fn().mockResolvedValue(1);

/** A fresh client per test, the way a Redis restart hands the app a new one. */
let redisClient: {
  defineCommand: ReturnType<typeof vi.fn>;
  writeSessionEvent: typeof mockScript;
  zrangebyscore: typeof mockRedisZrangebyscore;
  del: typeof mockRedisDel;
};

vi.mock("@/lib/redis", () => ({ getRedis: () => redisClient }));

import {
  writeSessionEvent,
  getBufferedEvents,
  getLiveRunEvents,
  liveRunEvents,
  clearBuffer,
} from "@/lib/pi/sse-buffer";

// ─── Helpers ────────────────────────────────────────────────────────────────

function makePayload(id: number, event: string, data: unknown): string {
  return JSON.stringify({ id, event, data });
}

/** The payload the script would assemble for the recorded call, given its ID. */
function recordedPayload(call: ScriptCall, id: number): string {
  const [, head, tail] = call.args;
  return `${head}${id}${tail}`;
}

/** Write one event, advancing the clock first so cumulative snapshots are not throttled. */
async function writeNoThrottle(
  sessionId: string,
  event: string,
  data: unknown,
  channel = `chat:events:${sessionId}`,
): Promise<number> {
  vi.advanceTimersByTime(1100);
  return writeSessionEvent({ sessionId, event, data, channel });
}

beforeEach(() => {
  vi.clearAllMocks();
  scriptCalls.length = 0;
  nextId = 1;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));
  mockRedisZrangebyscore.mockResolvedValue([]);
  mockRedisDel.mockResolvedValue(1);
  redisClient = {
    defineCommand: vi.fn(),
    writeSessionEvent: mockScript,
    zrangebyscore: mockRedisZrangebyscore,
    del: mockRedisDel,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("writeSessionEvent", () => {
  it("assigns the id, buffers the event and publishes it in one script call", async () => {
    const id = await writeSessionEvent({
      sessionId: "session-1",
      event: "done",
      data: {},
      channel: "chat:events:session-1",
    });

    expect(id).toBe(1);
    expect(scriptCalls).toHaveLength(1);
    expect(scriptCalls[0]!.keys).toEqual([
      "chat:sse:buf:session-1:counter",
      "chat:sse:buf:session-1",
    ]);
    expect(scriptCalls[0]!.args).toEqual([
      "store",
      '{"id":',
      ',"event":"done","data":{}}',
      "500", // buffer cap
      "1800", // buffer TTL: replays survive a long tool call
      "86400", // counter TTL: IDs stay monotonic across a long idle stretch
      "chat:events:session-1",
    ]);
  });

  it("builds the stored payload in the wire shape the readers parse", async () => {
    const id = await writeSessionEvent({
      sessionId: "session-1",
      event: "token",
      data: { turnId: "t1", text: "hi" },
      channel: "chat:events:session-1",
    });

    expect(recordedPayload(scriptCalls[0]!, id)).toBe(
      JSON.stringify({ id, event: "token", data: { turnId: "t1", text: "hi" } }),
    );
  });

  it("serializes a missing payload as null so the entry stays valid JSON", async () => {
    const id = await writeSessionEvent({
      sessionId: "session-1",
      event: "ping",
      data: undefined,
      channel: "chat:events:session-1",
    });

    const payload = recordedPayload(scriptCalls[0]!, id);
    expect(JSON.parse(payload)).toEqual({ id, event: "ping", data: null });
  });

  it("serializes the payload once", async () => {
    let serialized = 0;
    const data = {
      toJSON: () => {
        serialized += 1;
        return { text: "once" };
      },
    };

    await writeSessionEvent({
      sessionId: "session-1",
      event: "token",
      data,
      channel: "chat:events:session-1",
    });

    expect(serialized).toBe(1);
  });

  it("registers the script on the client once", async () => {
    await writeSessionEvent({
      sessionId: "session-1",
      event: "token",
      data: {},
      channel: "chat:events:session-1",
    });
    await writeSessionEvent({
      sessionId: "session-1",
      event: "done",
      data: {},
      channel: "chat:events:session-1",
    });

    expect(redisClient.defineCommand).toHaveBeenCalledTimes(1);
    const [name, definition] = redisClient.defineCommand.mock.calls[0] as [
      string,
      { numberOfKeys: number; lua: string },
    ];
    expect(name).toBe("writeSessionEvent");
    expect(definition.numberOfKeys).toBe(2);
    for (const operation of ["INCR", "ZADD", "ZREMRANGEBYRANK", "PUBLISH"]) {
      expect(definition.lua).toContain(operation);
    }
  });

  it("still assigns an ID to a throttled cumulative snapshot, without buffering it", async () => {
    expect(
      await writeSessionEvent({
        sessionId: "s-skip",
        event: "token",
        data: { text: "first" },
        channel: "chat:events:s-skip",
      }),
    ).toBe(1);
    // Inside the 1s window: the script announces the event without storing it.
    expect(
      await writeSessionEvent({
        sessionId: "s-skip",
        event: "token",
        data: { text: "second" },
        channel: "chat:events:s-skip",
      }),
    ).toBe(2);

    expect(scriptCalls.map((call) => call.args[0])).toEqual(["store", "live"]);
  });

  it("buffers a cumulative snapshot again once the interval has passed", async () => {
    await writeSessionEvent({
      sessionId: "s-interval",
      event: "token",
      data: { text: "first" },
      channel: "chat:events:s-interval",
    });
    vi.advanceTimersByTime(1000);
    await writeSessionEvent({
      sessionId: "s-interval",
      event: "token",
      data: { text: "second" },
      channel: "chat:events:s-interval",
    });

    expect(scriptCalls.map((call) => call.args[0])).toEqual(["store", "store"]);
  });

  it("never throttles non-cumulative events, even back to back", async () => {
    await writeSessionEvent({
      sessionId: "s-tools",
      event: "tool_start",
      data: { toolCallId: "1" },
      channel: "chat:events:s-tools",
    });
    await writeSessionEvent({
      sessionId: "s-tools",
      event: "tool_end",
      data: { toolCallId: "1" },
      channel: "chat:events:s-tools",
    });
    await writeSessionEvent({
      sessionId: "s-tools",
      event: "done",
      data: {},
      channel: "chat:events:s-tools",
    });

    expect(scriptCalls.map((call) => call.args[0])).toEqual(["store", "store", "store"]);
  });

  it("throttles per session, not globally", async () => {
    await writeSessionEvent({
      sessionId: "s-thr-a",
      event: "token",
      data: { text: "a" },
      channel: "chat:events:s-thr-a",
    });
    await writeSessionEvent({
      sessionId: "s-thr-b",
      event: "token",
      data: { text: "b" },
      channel: "chat:events:s-thr-b",
    });

    expect(scriptCalls.map((call) => call.args[0])).toEqual(["store", "store"]);
  });

  it("assigns incrementing IDs and separate keys per session", async () => {
    expect(await writeNoThrottle("session-a", "done", {})).toBe(1);
    expect(await writeNoThrottle("session-b", "done", {})).toBe(2);

    expect(scriptCalls.map((call) => call.keys)).toEqual([
      ["chat:sse:buf:session-a:counter", "chat:sse:buf:session-a"],
      ["chat:sse:buf:session-b:counter", "chat:sse:buf:session-b"],
    ]);
  });

  it("publishes a notice with no event ID and no buffer entry", async () => {
    const id = await writeSessionEvent({
      sessionId: "session-1",
      event: "tool_approval_request",
      data: { toolCallId: "tc-1" },
      channel: "chat:events:session-1",
      notice: true,
    });

    expect(id).toBe(-1);
    expect(scriptCalls[0]!.args[0]).toBe("notice");
  });
});

describe("getBufferedEvents", () => {
  it("returns events with ID > lastEventId", async () => {
    const events = [
      makePayload(3, "token", { text: "third" }),
      makePayload(4, "token", { text: "fourth" }),
    ];
    mockRedisZrangebyscore.mockResolvedValueOnce(events);

    const result = await getBufferedEvents("session-1", 2);

    expect(mockRedisZrangebyscore).toHaveBeenCalledWith(
      "chat:sse:buf:session-1",
      3, // lastEventId + 1
      "+inf",
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ id: 3, event: "token", data: { text: "third" } });
    expect(result[1]).toEqual({ id: 4, event: "token", data: { text: "fourth" } });
  });

  it("returns all events when lastEventId is -1", async () => {
    const events = [
      makePayload(1, "token", { text: "first" }),
      makePayload(2, "thinking", { thinking: "reasoning" }),
    ];
    mockRedisZrangebyscore.mockResolvedValueOnce(events);

    const result = await getBufferedEvents("session-1", -1);

    expect(mockRedisZrangebyscore).toHaveBeenCalledWith(
      "chat:sse:buf:session-1",
      0, // -1 + 1 = 0
      "+inf",
    );
    expect(result).toHaveLength(2);
  });

  it("returns events in order (oldest first)", async () => {
    // zrangebyscore returns in ascending score order by default
    const events = [
      makePayload(1, "token", { text: "first" }),
      makePayload(2, "token", { text: "second" }),
      makePayload(3, "done", {}),
    ];
    mockRedisZrangebyscore.mockResolvedValueOnce(events);

    const result = await getBufferedEvents("session-1", 0);

    expect(result[0]!.id).toBe(1);
    expect(result[1]!.id).toBe(2);
    expect(result[2]!.id).toBe(3);
  });

  it("returns empty array when no events", async () => {
    mockRedisZrangebyscore.mockResolvedValueOnce([]);

    const result = await getBufferedEvents("session-1", 0);
    expect(result).toEqual([]);
  });

  it("skips malformed entries gracefully", async () => {
    mockRedisZrangebyscore.mockResolvedValueOnce([
      "not-json",
      makePayload(1, "token", { text: "valid" }),
      "{broken",
    ]);

    const result = await getBufferedEvents("session-1", 0);

    // Only the valid entry should be returned
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({ id: 1, event: "token", data: { text: "valid" } });
  });

  it("handles Redis errors gracefully", async () => {
    mockRedisZrangebyscore.mockRejectedValueOnce(new Error("Redis down"));

    const result = await getBufferedEvents("session-1", 0);
    expect(result).toEqual([]);
  });

  it("handles non-string entries in result", async () => {
    // Some Redis drivers return numbers or nulls
    mockRedisZrangebyscore.mockResolvedValueOnce([
      null,
      makePayload(1, "token", { text: "valid" }),
      42,
    ]);

    const result = await getBufferedEvents("session-1", 0);
    expect(result).toHaveLength(1);
  });
});

describe("clearBuffer", () => {
  it("deletes the buffer key but NOT the counter key", async () => {
    await clearBuffer("session-1");

    expect(mockRedisDel).toHaveBeenCalledWith("chat:sse:buf:session-1");
    // The counter is intentionally preserved so event IDs stay monotonic
    // across generations  clients reconnecting with a Last-Event-ID from a
    // previous generation must keep receiving newer events.
    expect(mockRedisDel).not.toHaveBeenCalledWith("chat:sse:buf:session-1:counter");
  });

  it("forgets the throttle state so the next generation's first snapshot is buffered", async () => {
    await writeSessionEvent({
      sessionId: "s-new-gen",
      event: "token",
      data: { text: "first" },
      channel: "chat:events:s-new-gen",
    });
    // A second generation starting inside the throttle window: without the
    // reset its first cumulative snapshot would be dropped from the (already
    // cleared) buffer, leaving a reconnecting client nothing to replay.
    await clearBuffer("s-new-gen");
    await writeSessionEvent({
      sessionId: "s-new-gen",
      event: "token",
      data: { text: "second" },
      channel: "chat:events:s-new-gen",
    });

    expect(scriptCalls.map((call) => call.args[0])).toEqual(["store", "store"]);
  });

  it("handles Redis errors gracefully", async () => {
    mockRedisDel.mockRejectedValueOnce(new Error("Redis down"));

    // Should not throw
    await expect(clearBuffer("session-1")).resolves.toBeUndefined();
  });
});

describe("SSE buffer lifecycle", () => {
  it("full lifecycle: buffer events, read them back, clear", async () => {
    // Buffer three events (spaced out so cumulative snapshots are not throttled)
    const id1 = await writeNoThrottle("s-lifecycle", "token", { text: "hello" });
    expect(id1).toBe(1);
    const id2 = await writeNoThrottle("s-lifecycle", "tool_end", { toolCallId: "t1" });
    expect(id2).toBe(2);
    const id3 = await writeNoThrottle("s-lifecycle", "done", {});
    expect(id3).toBe(3);

    // Read back events after ID 0 (all events)
    mockRedisZrangebyscore.mockResolvedValueOnce([
      makePayload(1, "token", { text: "hello" }),
      makePayload(2, "tool_end", { toolCallId: "t1" }),
      makePayload(3, "done", {}),
    ]);
    const allEvents = await getBufferedEvents("s-lifecycle", 0);
    expect(allEvents).toHaveLength(3);

    // Read back events after ID 1 (skip first event)
    mockRedisZrangebyscore.mockResolvedValueOnce([
      makePayload(2, "tool_end", { toolCallId: "t1" }),
      makePayload(3, "done", {}),
    ]);
    const afterFirst = await getBufferedEvents("s-lifecycle", 1);
    expect(afterFirst).toHaveLength(2);
    expect(afterFirst[0]!.id).toBe(2);

    // Clear buffer (events only  counter survives)
    await clearBuffer("s-lifecycle");
    expect(mockRedisDel).toHaveBeenCalledWith("chat:sse:buf:s-lifecycle");
    expect(mockRedisDel).not.toHaveBeenCalledWith("chat:sse:buf:s-lifecycle:counter");
  });

  it("reconnect scenario: client reconnects with lastEventId", async () => {
    // Client had received up to event ID 5, then disconnected
    // Server has buffered events 1-10
    const bufferedEvents = Array.from({ length: 10 }, (_, i) =>
      makePayload(i + 1, "token", { text: `chunk-${i + 1}` }),
    );
    mockRedisZrangebyscore.mockResolvedValueOnce(
      bufferedEvents.slice(5), // events 6-10 (score > 5)
    );

    const result = await getBufferedEvents("session-1", 5);

    expect(result).toHaveLength(5);
    expect(result[0]!.id).toBe(6);
    expect(result[4]!.id).toBe(10);
  });
});

describe("liveRunEvents", () => {
  const ev = (id: number, event: string) => ({ id, event, data: {} });

  it("keeps every event while a run is still going", () => {
    const events = [ev(1, "turn_start"), ev(2, "token"), ev(3, "thinking")];
    expect(liveRunEvents(events)).toEqual(events);
  });

  it("drops a finished run, so a reconnect cannot rebuild it", () => {
    // The whole run is still buffered after it ended. replaying it would
    // rebuild a reply that is already on screen from the DB, token by token,
    // and then drop the rebuild on the following done.
    const events = [ev(1, "turn_start"), ev(2, "token"), ev(3, "token"), ev(4, "done")];
    expect(liveRunEvents(events)).toEqual([]);
  });

  it("keeps what a new run wrote after the previous one finished", () => {
    const events = [ev(1, "turn_start"), ev(2, "done"), ev(3, "turn_start"), ev(4, "token")];
    expect(liveRunEvents(events)).toEqual([ev(3, "turn_start"), ev(4, "token")]);
  });

  it("treats an error as terminal too", () => {
    expect(liveRunEvents([ev(1, "token"), ev(2, "error")])).toEqual([]);
  });

  it("is empty for an empty buffer", () => {
    expect(liveRunEvents([])).toEqual([]);
  });

  it("reads only the live run from redis", async () => {
    mockRedisZrangebyscore.mockResolvedValueOnce([
      makePayload(1, "turn_start", { turnId: "t1" }),
      makePayload(2, "done", {}),
      makePayload(3, "turn_start", { turnId: "t2" }),
      makePayload(4, "token", { turnId: "t2", text: "live" }),
    ]);

    const live = await getLiveRunEvents("session-1", -1);

    expect(live.map((e) => e.id)).toEqual([3, 4]);
  });
});
