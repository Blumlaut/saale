import { describe, it, expect, vi, beforeEach } from "vitest";
import { publishSessionEvent, subscribeSessionEvents } from "@/lib/pi/session-events";
import { getLastBufferedEvent } from "@/lib/pi/sse-buffer";

// The approval gate persists requests in Redis and coordinates cross-process
// resolution over Redis pub/sub. Replace the real (ioredis-backed) module
// with an in-memory implementation so tests run without a Redis server.
vi.mock("@/lib/redis", () => import("../../helpers/in-memory-redis"));

// The approval gate enriches requests with a resolved summary, which may
// look up the referenced record. Tests run without a database  every
// lookup resolves to "not found".
vi.mock("@/lib/db", () => ({
  prisma: {
    infraMachine: { findFirst: vi.fn().mockResolvedValue(null) },
    calendarEvent: { findFirst: vi.fn().mockResolvedValue(null) },
    task: { findFirst: vi.fn().mockResolvedValue(null) },
    chatSession: { findFirst: vi.fn().mockResolvedValue(null) },
    emailMessage: { findMany: vi.fn().mockResolvedValue([]) },
    queueTask: { findFirst: vi.fn().mockResolvedValue(null) },
    agentDefinition: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

import { resetMockRedis, getRedis } from "../../helpers/in-memory-redis";
import {
  waitForApproval,
  resolveApproval,
  acceptPendingApprovals,
  createChatApprovalEmitter,
  getPendingApprovals,
  APPROVAL_TIMEOUT_MS,
  type ApprovalRequest,
} from "@/lib/pi/tool-approval-gate";

// Unique IDs per test: resolution events travel on the shared session bus,
// so reusing a toolCallId/sessionId across tests lets a leftover event from
// one test settle another test's wait.
let idCounter = 0;

function makeUniqueIds(prefix: string): { toolCallId: string; sessionId: string } {
  idCounter += 1;
  return { toolCallId: `${prefix}-${idCounter}`, sessionId: `${prefix}-session-${idCounter}` };
}

describe("tool-approval-gate", () => {
  beforeEach(() => {
    resetMockRedis();
  });

  /**
   * Wait for the request to reach Redis.
   *
   * `waitForApproval` persists it without blocking the wait, and a resolve reads
   * the key, so a resolve that lands first finds nothing and returns false.
   */
  async function stored(request: ApprovalRequest): Promise<void> {
    await vi.waitFor(async () => {
      expect(await getPendingApprovals(request.sessionId)).toContainEqual(
        expect.objectContaining({ toolCallId: request.toolCallId }),
      );
    });
  }

  const makeRequest = (): ApprovalRequest => {
    const { toolCallId, sessionId } = makeUniqueIds("tc");
    return {
      toolCallId,
      toolName: "bash",
      sessionId,
      userId: "user-1",
      args: { cmd: "ls" },
      createdAt: Date.now(),
      expiresAt: Date.now() + APPROVAL_TIMEOUT_MS,
    };
  };

  // ─── waitForApproval / resolveApproval ───────────────────────────────

  describe("waitForApproval / resolveApproval", () => {
    it("resolves true when approved", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);

      await stored(request);
      await resolveApproval(request.sessionId, request.toolCallId, true);

      const result = await promise;
      expect(result).toBe("approved");
    });

    it("resolves denied when denied", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);

      await stored(request);
      await resolveApproval(request.sessionId, request.toolCallId, false);

      const result = await promise;
      expect(result).toBe("denied");
    });

    it("returns false for non-existent approval", async () => {
      const resolved = await resolveApproval("fake-session", "fake-tc", true);
      expect(resolved).toBe(false);
    });

    it("resolves denied on timeout", async () => {
      const request: ApprovalRequest = {
        toolCallId: "tc-timeout-gate",
        toolName: "bash",
        sessionId: "session-timeout-gate",
        userId: "user-1",
        args: {},
        createdAt: Date.now(),
        expiresAt: Date.now() + 50,
      };
      vi.useFakeTimers();
      try {
        const promise = waitForApproval(request);
        await vi.advanceTimersByTimeAsync(50);
        expect(await promise).toBe("denied");
      } finally {
        vi.useRealTimers();
      }
    });

    it("stores and retrieves pending approvals in Redis", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);

      await stored(request);

      const pending = await getPendingApprovals(request.sessionId);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.toolName).toBe("bash");

      await resolveApproval(request.sessionId, request.toolCallId, true);
      await promise;
    });

    it("getPendingApprovals excludes resolved requests", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);

      await stored(request);
      await resolveApproval(request.sessionId, request.toolCallId, true);
      await promise;

      const pending = await getPendingApprovals(request.sessionId);
      expect(pending).toHaveLength(0);
    });

    it("resolves from a resolution event published by another process", async () => {
      // Simulates the web API route (or Telegram callback) resolving an
      // approval whose agent runs in a different process: no in-process
      // promise exists here  only the session bus event can wake the wait.
      const request = { ...makeRequest(), toolCallId: "tc-bus", sessionId: "session-bus" };
      const promise = waitForApproval(request);

      // The subscription is installed asynchronously, so announce the decision
      // until the wait picks it up. an announcement that lands first is lost.
      let outcome: string | undefined;
      void promise.then((value) => {
        outcome = value;
      });
      await vi.waitFor(async () => {
        await publishSessionEvent(request.sessionId, "tool_approval_resolved", {
          sessionId: request.sessionId,
          toolCallId: request.toolCallId,
          toolName: request.toolName,
          approved: true,
          expiresAt: new Date(request.expiresAt).toISOString(),
        });
        expect(outcome).toBe("approved");
      });

      expect(await promise).toBe("approved");
    });

    it("resolves false and cleans up when the agent is aborted", async () => {
      const request = { ...makeRequest(), toolCallId: "tc-abort", sessionId: "session-abort" };
      const controller = new AbortController();
      const promise = waitForApproval(request, controller.signal);

      await stored(request);
      controller.abort();

      const result = await promise;
      expect(result).toBe("aborted");

      const pending = await getPendingApprovals(request.sessionId);
      expect(pending).toHaveLength(0);
    });

    it("records a cancellation, not a denial, when the run is aborted", async () => {
      const request = { ...makeRequest(), toolCallId: "tc-abort-record" };
      const controller = new AbortController();
      const promise = waitForApproval(request, controller.signal);

      await stored(request);
      controller.abort();
      expect(await promise).toBe("aborted");

      // Nothing was decided by the user, so no decision may be recorded.
      expect(await resolveApproval(request.sessionId, request.toolCallId, false)).toBe(false);
      expect(await getPendingApprovals(request.sessionId)).toHaveLength(0);

      const raw = await getRedis().get(`saale:approval:${request.sessionId}:${request.toolCallId}`);
      expect(JSON.parse(raw as string)).toMatchObject({ cancelled: true });
      expect(JSON.parse(raw as string).approved).toBeUndefined();
    });

    it("prefers a decision that landed just before the abort", async () => {
      const request = { ...makeRequest(), toolCallId: "tc-abort-raced" };
      const controller = new AbortController();
      const promise = waitForApproval(request, controller.signal);

      await stored(request);
      // The user approved in another process, the run is stopped immediately
      // after: the recorded decision is the truth, not the abort.
      await resolveApproval(request.sessionId, request.toolCallId, true);
      controller.abort();

      expect(await promise).toBe("approved");
    });

    it("timeout records a denial so no stale approval survives", async () => {
      const request: ApprovalRequest = {
        ...makeRequest(),
        toolCallId: "tc-tout-cleanup",
        sessionId: "session-tout-cleanup",
        expiresAt: Date.now() + 60,
      };
      const promise = waitForApproval(request);

      expect(await promise).toBe("denied");

      // The timed-out request is not pending anymore…
      const pending = await getPendingApprovals(request.sessionId);
      expect(pending).toHaveLength(0);

      // …and a late approval attempt is idempotently rejected (already
      // decided by the timeout), so the client can dismiss the stale card.
      const late = await resolveApproval(request.sessionId, request.toolCallId, true);
      expect(late).toBe(false);
    });

    it("getPendingApprovals filters expired requests", async () => {
      const expiredRequest: ApprovalRequest = {
        toolCallId: "tc-expired",
        toolName: "bash",
        sessionId: "session-expired",
        userId: "user-1",
        args: {},
        createdAt: Date.now() - 10000,
        expiresAt: Date.now() - 5000,
      };
      const promise = waitForApproval(expiredRequest);
      await promise;

      const pending = await getPendingApprovals("session-expired");
      expect(pending).toHaveLength(0);
    });
  });

  // ─── acceptPendingApprovals ──────────────────────────────────────────

  describe("acceptPendingApprovals", () => {
    it("accepts every approval waiting in the chat", async () => {
      const base = makeRequest();
      const first: ApprovalRequest = {
        ...base,
        toolCallId: "tc-accept-first",
        sessionId: "session-accept-all",
      };
      const second: ApprovalRequest = {
        ...base,
        toolCallId: "tc-accept-second",
        sessionId: "session-accept-all",
      };
      const waits = [waitForApproval(first), waitForApproval(second)];
      await stored(first);
      await stored(second);

      expect(await acceptPendingApprovals("user-1", first.sessionId)).toBe(2);

      expect(await Promise.all(waits)).toEqual(["approved", "approved"]);
      expect(await getPendingApprovals(first.sessionId)).toHaveLength(0);
    });

    it("leaves another account's request waiting", async () => {
      const request: ApprovalRequest = {
        ...makeRequest(),
        toolCallId: "tc-accept-foreign",
        sessionId: "session-accept-foreign",
        userId: "user-2",
      };
      const wait = waitForApproval(request);
      await stored(request);

      expect(await acceptPendingApprovals("user-1", request.sessionId)).toBe(0);
      expect(await getPendingApprovals(request.sessionId)).toHaveLength(1);

      await resolveApproval(request.sessionId, request.toolCallId, false);
      expect(await wait).toBe("denied");
    });

    it("has nothing to accept in a chat that is not waiting", async () => {
      expect(await acceptPendingApprovals("user-1", "session-accept-idle")).toBe(0);
    });
  });

  // ─── A subagent's card ───────────────────────────────────────────────

  describe("a subagent's card", () => {
    /** A request from a child chat, as the gate builds it. */
    const makeChildRequest = () => {
      const request = makeRequest();
      return { ...request, parentSessionId: `${request.sessionId}-parent` };
    };

    it("is announced on the parent chat's channel too", async () => {
      const request = makeChildRequest();
      const events: string[] = [];
      const unsubscribe = await subscribeSessionEvents(request.parentSessionId, (event) => {
        events.push(event.event);
      });

      createChatApprovalEmitter(request.sessionId)(request);

      await vi.waitFor(() => expect(events).toContain("tool_approval_request"));
      // The parent's run stream and replay buffer stay its own.
      expect(await getLastBufferedEvent(request.parentSessionId as string)).toBeNull();
      unsubscribe();
    });

    it("clears the parent's card when the child's call is decided", async () => {
      const request = makeChildRequest();
      const events: string[] = [];
      const unsubscribe = await subscribeSessionEvents(request.parentSessionId, (event) => {
        events.push(event.event);
      });
      const wait = waitForApproval(request);
      await stored(request);

      await resolveApproval(request.sessionId, request.toolCallId, true);

      expect(await wait).toBe("approved");
      await vi.waitFor(() => expect(events).toContain("tool_approval_resolved"));
      expect(await getLastBufferedEvent(request.parentSessionId as string)).toBeNull();
      unsubscribe();
    });
  });

  // ─── Double resolution safety ────────────────────────────────────────

  describe("double resolution", () => {
    it("lets only one of two concurrent decisions win", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);
      await stored(request);

      const [first, second] = await Promise.all([
        resolveApproval(request.sessionId, request.toolCallId, true),
        resolveApproval(request.sessionId, request.toolCallId, false),
      ]);

      expect([first, second].filter(Boolean)).toHaveLength(1);
      expect(await promise).toBe(first ? "approved" : "denied");
    });

    it("ignores second resolve", async () => {
      const request = makeRequest();
      const promise = waitForApproval(request);

      await stored(request);
      await resolveApproval(request.sessionId, request.toolCallId, true);
      const result = await promise;
      expect(result).toBe("approved");

      const second = await resolveApproval(request.sessionId, request.toolCallId, false);
      expect(second).toBe(false);
    });
  });
});
