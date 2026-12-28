import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockWriteSessionEvent = vi.fn().mockResolvedValue(1);
const mockClearBuffer = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/pi/sse-buffer", () => ({
  writeSessionEvent: (...args: unknown[]) => mockWriteSessionEvent(...args),
  clearBuffer: (...args: unknown[]) => mockClearBuffer(...args),
}));

// A fake Redis subscriber connection (createRedisClient).
const subscriberHandlers: Record<string, Set<(channel: string, message: string) => void>> = {};
const mockSubscribe = vi.fn().mockResolvedValue("OK");
const mockUnsubscribe = vi.fn().mockResolvedValue("OK");
const mockOn = vi.fn((event: string, handler: (channel: string, message: string) => void) => {
  if (event === "message") {
    subscriberHandlers.message ??= new Set();
    subscriberHandlers.message.add(handler);
  }
  return subscriberClient;
});
const subscriberClient = { on: mockOn, subscribe: mockSubscribe, unsubscribe: mockUnsubscribe };

const mockCreateRedisClient = vi.fn().mockReturnValue(subscriberClient);
vi.mock("@/lib/redis", () => ({
  createRedisClient: () => mockCreateRedisClient(),
}));

import {
  publishSessionEvent,
  publishSessionNotice,
  subscribeSessionEvents,
  resetSessionEvents,
} from "@/lib/pi/session-events";

/** Deliver a pub/sub message to the shared subscriber as Redis would. */
function deliverMessage(channel: string, payload: string) {
  for (const handler of subscriberHandlers.message ?? []) {
    handler(channel, payload);
  }
}

describe("session-events bus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWriteSessionEvent.mockResolvedValue(1);
    mockClearBuffer.mockResolvedValue(undefined);
    // NOTE: do NOT clear subscriberHandlers.message  the module-level
    // subscriber connection (and its message handler) persists across tests
    // within this file; deliverMessage must keep reaching it.
  });

  describe("publishSessionEvent", () => {
    it("records the event in the buffer and publishes it to the session channel", async () => {
      mockWriteSessionEvent.mockResolvedValueOnce(42);

      const id = await publishSessionEvent("session-1", "token", { text: "hello" });

      expect(mockWriteSessionEvent).toHaveBeenCalledWith({
        sessionId: "session-1",
        event: "token",
        data: { text: "hello" },
        channel: "chat:events:session-1",
      });
      expect(id).toBe(42);
    });

    it("surfaces a write failure to the caller", async () => {
      mockWriteSessionEvent.mockRejectedValueOnce(new Error("Redis down"));

      await expect(publishSessionEvent("session-1", "done", {})).rejects.toThrow("Redis down");
    });
  });

  describe("publishSessionNotice", () => {
    it("publishes live without buffering or assigning an event id", async () => {
      await publishSessionNotice("session-1", "tool_approval_request", { toolCallId: "tc-1" });

      expect(mockWriteSessionEvent).toHaveBeenCalledWith({
        sessionId: "session-1",
        event: "tool_approval_request",
        data: { toolCallId: "tc-1" },
        channel: "chat:events:session-1",
        notice: true,
      });
    });

    it("surfaces a write failure to the caller", async () => {
      mockWriteSessionEvent.mockRejectedValueOnce(new Error("Redis down"));

      await expect(publishSessionNotice("session-1", "tool_approval_resolved", {})).rejects.toThrow(
        "Redis down",
      );
    });
  });

  describe("subscribeSessionEvents", () => {
    it("subscribes the shared connection to the session channel", async () => {
      const listener = vi.fn();
      const unsubscribe = await subscribeSessionEvents("session-1", listener);

      expect(mockCreateRedisClient).toHaveBeenCalledTimes(1);
      expect(mockSubscribe).toHaveBeenCalledWith("chat:events:session-1");

      unsubscribe();
      expect(mockUnsubscribe).toHaveBeenCalledWith("chat:events:session-1");
    });

    it("delivers live events to the listener", async () => {
      const listener = vi.fn();
      const unsubscribe = await subscribeSessionEvents("session-1", listener);

      deliverMessage(
        "chat:events:session-1",
        JSON.stringify({ id: 5, event: "token", data: { text: "x" } }),
      );

      expect(listener).toHaveBeenCalledWith({ id: 5, event: "token", data: { text: "x" } });
      unsubscribe();
    });

    it("refcounts: one Redis subscription for many local listeners", async () => {
      const a = vi.fn();
      const b = vi.fn();
      const unsubA = await subscribeSessionEvents("session-1", a);
      const unsubB = await subscribeSessionEvents("session-1", b);

      // Both listeners registered; only ONE channel subscription.
      expect(mockSubscribe).toHaveBeenCalledTimes(1);

      deliverMessage("chat:events:session-1", JSON.stringify({ id: 1, event: "done", data: {} }));
      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);

      // Re-subscribing the same session does not add another Redis subscription.
      const unsubC = await subscribeSessionEvents("session-1", vi.fn());
      unsubC();
      expect(mockSubscribe).toHaveBeenCalledTimes(1);

      unsubA();
      unsubB();
    });

    it("unsubscribes the channel only when the last listener leaves", async () => {
      const a = vi.fn();
      const unsubA = await subscribeSessionEvents("session-1", a);
      const unsubB = await subscribeSessionEvents("session-1", vi.fn());

      unsubA();
      expect(mockUnsubscribe).not.toHaveBeenCalled();

      unsubB();
      expect(mockUnsubscribe).toHaveBeenCalledWith("chat:events:session-1");
    });

    it("does not deliver events to unsubscribed listeners", async () => {
      const listener = vi.fn();
      const unsubscribe = await subscribeSessionEvents("session-1", listener);

      unsubscribe();
      deliverMessage("chat:events:session-1", JSON.stringify({ id: 1, event: "done", data: {} }));

      expect(listener).not.toHaveBeenCalled();
    });

    it("isolates channels per session", async () => {
      const listenerA = vi.fn();
      const listenerB = vi.fn();
      const unsubA = await subscribeSessionEvents("session-a", listenerA);
      const unsubB = await subscribeSessionEvents("session-b", listenerB);

      deliverMessage("chat:events:session-a", JSON.stringify({ id: 1, event: "done", data: {} }));

      expect(listenerA).toHaveBeenCalledTimes(1);
      expect(listenerB).not.toHaveBeenCalled();

      unsubA();
      unsubB();
    });

    it("survives a subscribe failure (caller relies on buffer replay)", async () => {
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockSubscribe.mockRejectedValueOnce(new Error("Redis down"));

      const listener = vi.fn();
      await expect(subscribeSessionEvents("session-1", listener)).resolves.toBeTypeOf("function");

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to subscribe to session events"),
        expect.any(Error),
      );
      consoleSpy.mockRestore();
    });
  });

  describe("resetSessionEvents", () => {
    it("clears the buffer", async () => {
      await resetSessionEvents("session-1");
      expect(mockClearBuffer).toHaveBeenCalledWith("session-1");
    });
  });
});
