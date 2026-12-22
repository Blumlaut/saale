import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  getPoolKey,
  getSessionDir,
  createAndPool,
  get,
  remove,
  evictIdle,
  evictAllSessions,
  getDispatcher,
  getPoolSize,
  getPoolKeys,
  markRebuildPending,
  clearPool,
  shutdown,
} from "@/lib/pi/agent-pool";
import { restoreEnv } from "../../helpers/env";

/** The clock the pool stamps entries with. tests move it forward themselves. */
const NOW = 1_000_000;
let now: ReturnType<typeof vi.spyOn>;

// Mock Redis (used by SseDispatcher via sse-buffer)
const mockRedisIncr = vi.fn().mockResolvedValue(1);
const mockRedisExpire = vi.fn().mockResolvedValue(1);
const mockRedisZadd = vi.fn().mockResolvedValue(true);
const mockRedisZremrangebyrank = vi.fn().mockResolvedValue(0);
const mockRedisDel = vi.fn().mockResolvedValue(1);

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    incr: mockRedisIncr,
    expire: mockRedisExpire,
    zadd: mockRedisZadd,
    zremrangebyrank: mockRedisZremrangebyrank,
    del: mockRedisDel,
  }),
}));

// Minimal mock matching only the properties the agent pool accesses
interface MockAgentSession {
  isStreaming: boolean;
  dispose: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  prompt: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  agent: {
    state: Record<string, never>;
    abort: ReturnType<typeof vi.fn>;
  };
}

function createMockAgentSession(isStreaming = false): MockAgentSession {
  return {
    isStreaming,
    dispose: vi.fn(),
    subscribe: vi.fn(),
    prompt: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
    agent: { state: {}, abort: vi.fn().mockResolvedValue(undefined) },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Mock type cast for testing
const asAgentSession = (mock: MockAgentSession) => mock as any;

interface MockModelRuntime {
  dispose: ReturnType<typeof vi.fn>;
}

function createMockModelRuntime(): MockModelRuntime {
  return { dispose: vi.fn().mockResolvedValue(undefined) };
}

const asModelRuntime = (mock: MockModelRuntime) => mock as unknown as ModelRuntime;

describe("agent-pool", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    now = vi.spyOn(Date, "now").mockReturnValue(NOW);
    await shutdown();
  });

  afterEach(async () => {
    now.mockRestore();
    await shutdown();
  });

  describe("getPoolKey", () => {
    it("combines userId and sessionId with colon separator", () => {
      expect(getPoolKey("user-1", "session-abc")).toBe("user-1:session-abc");
    });

    it("handles special characters in IDs", () => {
      expect(getPoolKey("user@domain.com", "session:abc")).toBe("user@domain.com:session:abc");
    });
  });

  describe("getSessionDir", () => {
    it("builds correct path with default UPLOADS_DIR", () => {
      const original = process.env.UPLOADS_DIR;
      delete process.env.UPLOADS_DIR;
      const dir = getSessionDir("user-1", "session-abc");
      expect(dir).toMatch(/pi_sessions\/user-1\/session-abc$/);
      restoreEnv("UPLOADS_DIR", original);
    });

    it("uses UPLOADS_DIR env var when set", () => {
      const original = process.env.UPLOADS_DIR;
      process.env.UPLOADS_DIR = "/app/uploads";
      const dir = getSessionDir("user-1", "session-abc");
      expect(dir).toBe("/app/uploads/pi_sessions/user-1/session-abc");
      restoreEnv("UPLOADS_DIR", original);
    });
  });

  describe("createAndPool", () => {
    it("creates a new pooled session", async () => {
      const mockSession = createMockAgentSession();
      const sessionDir = "/tmp/test-session";

      const entry = await createAndPool("test-key", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir,
      }));

      expect(entry.session).toBe(mockSession);
      expect(entry.sessionDir).toBe(sessionDir);
      expect(entry.lastPromptedMessageId).toBeNull();
      expect(entry.lastActive).toBeGreaterThan(0);
      expect(getPoolSize()).toBe(1);
    });

    it("returns existing session without recreating", async () => {
      const mockSession = createMockAgentSession();
      await createAndPool("test-key", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test-session",
      }));

      const mockSession2 = createMockAgentSession();
      const entry = await createAndPool("test-key", async () => ({
        session: asAgentSession(mockSession2),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/other-session",
      }));

      // Should return the original session, not the new one
      expect(entry.session).toBe(mockSession);
      expect(entry.sessionDir).toBe("/tmp/test-session");
      expect(getPoolSize()).toBe(1);
    });

    it("updates lastActive on hit", async () => {
      await createAndPool("test-key", async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      const first = get("test-key");
      expect(first).toBeDefined();
      const firstActive = first!.lastActive;

      // The pool stamps each touch, so a later read must be a later clock.
      now.mockReturnValue(NOW + 1_000);

      const second = await createAndPool("test-key", async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/other",
      }));

      expect(second.lastActive).toBeGreaterThan(firstActive);
    });

    it("shares one creation between concurrent callers", async () => {
      // Two requests for the same chat can overlap (a message sent while
      // /compact is still spinning up its session). Both must get the same
      // AgentSession  two live sessions over one transcript silently fork it.
      const mockSession = createMockAgentSession();
      let releaseCreation = () => {};
      const createFn = vi.fn(
        () =>
          new Promise<{ session: AgentSession; sessionDir: string; modelRuntime: ModelRuntime }>(
            (resolve) => {
              releaseCreation = () =>
                resolve({
                  session: asAgentSession(mockSession),
                  sessionDir: "/tmp/shared",
                  modelRuntime: asModelRuntime(createMockModelRuntime()),
                });
            },
          ),
      );

      const first = createAndPool("test-key", createFn);
      const second = createAndPool("test-key", createFn);
      releaseCreation();
      const [a, b] = await Promise.all([first, second]);

      expect(createFn).toHaveBeenCalledTimes(1);
      expect(a.session).toBe(mockSession);
      expect(b).toBe(a);
      expect(getPoolSize()).toBe(1);
    });

    it("creates a new session after a teardown, not the one that was pending", async () => {
      const pendingSession = createMockAgentSession();
      let releaseCreation = () => {};
      const pending = createAndPool(
        "test-key",
        () =>
          new Promise<{ session: AgentSession; sessionDir: string; modelRuntime: ModelRuntime }>(
            (resolve) => {
              releaseCreation = () =>
                resolve({
                  session: asAgentSession(pendingSession),
                  sessionDir: "/tmp/pending",
                  modelRuntime: asModelRuntime(createMockModelRuntime()),
                });
            },
          ),
      );

      await shutdown();
      releaseCreation();
      await pending;

      const freshSession = createMockAgentSession();
      const entry = await createAndPool("test-key", async () => ({
        session: asAgentSession(freshSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/fresh",
      }));

      expect(entry.session).toBe(freshSession);
      expect(getPoolSize()).toBe(1);
    });

    it("handles multiple sessions independently", async () => {
      const session1 = createMockAgentSession();
      const session2 = createMockAgentSession();

      await createAndPool("key-1", async () => ({
        session: asAgentSession(session1),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/1",
      }));
      await createAndPool("key-2", async () => ({
        session: asAgentSession(session2),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/2",
      }));

      expect(getPoolSize()).toBe(2);
      expect(get("key-1")!.session).toBe(session1);
      expect(get("key-2")!.session).toBe(session2);
    });
  });

  describe("get", () => {
    it("returns undefined for missing key", () => {
      expect(get("nonexistent")).toBeUndefined();
    });

    it("returns existing session", async () => {
      const mockSession = createMockAgentSession();
      await createAndPool("test-key", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      const entry = get("test-key");
      expect(entry).toBeDefined();
      expect(entry!.session).toBe(mockSession);
    });

    it("updates lastActive", async () => {
      await createAndPool("test-key", async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      const first = get("test-key")!;
      const firstActive = first.lastActive;

      // The pool stamps each touch, so a later read must be a later clock.
      now.mockReturnValue(NOW + 1_000);

      const second = get("test-key")!;
      expect(second.lastActive).toBeGreaterThan(firstActive);
    });
  });

  describe("remove", () => {
    it("removes session and disposes agent and its model runtime", async () => {
      const mockSession = createMockAgentSession();
      const modelRuntime = createMockModelRuntime();
      // Pool key format: userId:sessionId
      const poolKey = "user-1:session-abc";
      const sessionId = "session-abc";
      await createAndPool(poolKey, async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(modelRuntime),
        sessionDir: "/tmp/test",
      }));
      // Create dispatcher (as the stream route would)
      getDispatcher(sessionId);

      await remove(poolKey);

      expect(getPoolSize()).toBe(0);
      expect(get(poolKey)).toBeUndefined();
      expect(mockSession.dispose).toHaveBeenCalled();
      expect(modelRuntime.dispose).toHaveBeenCalled();
      expect(mockSession.dispose.mock.invocationCallOrder[0]!).toBeLessThan(
        modelRuntime.dispose.mock.invocationCallOrder[0]!,
      );
      // The dispatcher is disposed WITHOUT touching Redis  the event buffer
      // is cleared per-generation (see resetSessionEvents), not on pool
      // removal, so Last-Event-ID reconnects keep working.
      expect(mockRedisDel).not.toHaveBeenCalled();
    });

    it("logs a runtime dispose failure and still removes the entry", async () => {
      const mockSession = createMockAgentSession();
      const modelRuntime = {
        dispose: vi.fn().mockRejectedValue(new Error("credential write in flight")),
      };
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      await createAndPool("user-1:session-abc", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(modelRuntime),
        sessionDir: "/tmp/test",
      }));

      await expect(remove("user-1:session-abc")).resolves.toBeUndefined();

      expect(consoleError).toHaveBeenCalledWith(
        "Failed to dispose a model runtime:",
        expect.any(Error),
      );
      expect(getPoolSize()).toBe(0);
      consoleError.mockRestore();
    });

    it("is no-op for missing key", async () => {
      await expect(remove("nonexistent")).resolves.toBeUndefined();
      expect(getPoolSize()).toBe(0);
    });
  });

  describe("evictIdle", () => {
    it("does not evict recently active sessions", async () => {
      const mockSession = createMockAgentSession();
      await createAndPool("user-1:session-abc", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      await evictIdle();

      expect(getPoolSize()).toBe(1);
      expect(mockSession.dispose).not.toHaveBeenCalled();
    });

    it("does not evict streaming sessions even if idle", async () => {
      const mockSession = createMockAgentSession(true); // isStreaming = true
      const entry = await createAndPool("user-1:session-abc", async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      // Manually set lastActive to 1 hour ago (beyond MAX_IDLE_MS of 30min)
      entry.lastActive = Date.now() - 60 * 60 * 1000;

      await evictIdle();

      expect(getPoolSize()).toBe(1);
      expect(mockSession.dispose).not.toHaveBeenCalled();
    });

    // The hard cap exists to bound memory, but it must not cut a live
    // generation: disposing a streaming session aborts the run and drops every
    // connected client's stream.
    it("never evicts a streaming session to enforce the pool cap", async () => {
      const running = createMockAgentSession(true); // isStreaming = true
      const runningEntry = await createAndPool("user-1:running", async () => ({
        session: asAgentSession(running),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/running",
      }));
      // Oldest entry of all  a naive "evict the oldest" would pick it first.
      runningEntry.lastActive = 0;

      for (let i = 0; i < 101; i++) {
        await createAndPool(`user-${i}:session-${i}`, async () => ({
          session: asAgentSession(createMockAgentSession()),
          modelRuntime: asModelRuntime(createMockModelRuntime()),
          sessionDir: `/tmp/session-${i}`,
        }));
      }
      // createAndPool enforces the cap on the way in, so the pool never grows
      // past it  and the running session, the oldest entry of all, survives
      // every pass.
      await evictIdle();
      expect(running.dispose).not.toHaveBeenCalled();
      expect(getPoolKeys()).toContain("user-1:running");
      expect(getPoolSize()).toBeLessThanOrEqual(100);
    });

    // A settings change during a run cannot evict the session it would abort,
    // so it marks it instead. The next pass must pick that up.
    it("evicts a session marked for a rebuild even while it is active", async () => {
      const mockSession = createMockAgentSession();
      const poolKey = "user-1:session-abc";
      await createAndPool(poolKey, async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      markRebuildPending(poolKey);
      await evictIdle();

      expect(getPoolSize()).toBe(0);
      expect(mockSession.dispose).toHaveBeenCalled();
    });

    it("keeps a session marked for a rebuild while it is streaming", async () => {
      const mockSession = createMockAgentSession(true);
      const poolKey = "user-1:session-abc";
      await createAndPool(poolKey, async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      markRebuildPending(poolKey);
      await evictIdle();

      expect(getPoolKeys()).toContain(poolKey);
      expect(mockSession.dispose).not.toHaveBeenCalled();
    });

    it("rebuilds a session marked stale before reusing it", async () => {
      const stale = createMockAgentSession(true);
      const fresh = createMockAgentSession();
      const poolKey = "user-1:session-abc";
      await createAndPool(poolKey, async () => ({
        session: asAgentSession(stale),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      // Settings changed mid-turn, then the turn ended.
      markRebuildPending(poolKey);
      stale.isStreaming = false;

      const createFn = vi.fn(async () => ({
        session: asAgentSession(fresh),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));
      const entry = await createAndPool(poolKey, createFn);

      expect(createFn).toHaveBeenCalledTimes(1);
      expect(stale.dispose).toHaveBeenCalled();
      expect(entry.session).toBe(fresh);
    });

    it("reuses a session marked stale while its run is still in flight", async () => {
      const stale = createMockAgentSession(true);
      const poolKey = "user-1:session-abc";
      await createAndPool(poolKey, async () => ({
        session: asAgentSession(stale),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));

      markRebuildPending(poolKey);

      const createFn = vi.fn(async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/test",
      }));
      const entry = await createAndPool(poolKey, createFn);

      expect(createFn).not.toHaveBeenCalled();
      expect(entry.session).toBe(stale);
      expect(stale.dispose).not.toHaveBeenCalled();
    });

    it("evicts idle non-streaming sessions and disposes their model runtimes", async () => {
      const mockSession = createMockAgentSession(false); // isStreaming = false
      const modelRuntime = createMockModelRuntime();
      const poolKey = "user-1:session-abc";
      const sessionId = "session-abc";
      const entry = await createAndPool(poolKey, async () => ({
        session: asAgentSession(mockSession),
        modelRuntime: asModelRuntime(modelRuntime),
        sessionDir: "/tmp/test",
      }));
      // Create dispatcher (as the stream route would)
      getDispatcher(sessionId);

      // Manually set lastActive to 1 hour ago (beyond MAX_IDLE_MS of 30min)
      entry.lastActive = Date.now() - 60 * 60 * 1000;

      await evictIdle();

      expect(getPoolSize()).toBe(0);
      expect(mockSession.dispose).toHaveBeenCalled();
      expect(modelRuntime.dispose).toHaveBeenCalled();
      // No Redis buffer cleanup on eviction (buffer is generation-scoped).
      expect(mockRedisDel).not.toHaveBeenCalled();
    });
  });

  describe("evictAllSessions", () => {
    it("drops every pooled session and disposes its agent", async () => {
      const first = createMockAgentSession();
      const second = createMockAgentSession();
      await createAndPool("user-1:session-a", async () => ({
        session: asAgentSession(first),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/a",
      }));
      await createAndPool("user-2:session-b", async () => ({
        session: asAgentSession(second),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/b",
      }));

      const evicted = await evictAllSessions();

      expect(evicted).toBe(2);
      expect(getPoolSize()).toBe(0);
      expect(first.dispose).toHaveBeenCalled();
      expect(second.dispose).toHaveBeenCalled();
    });

    it("is a no-op on an empty pool", async () => {
      expect(await evictAllSessions()).toBe(0);
    });
  });

  describe("getPoolKeys", () => {
    it("returns all pool keys", async () => {
      await createAndPool("key-1", async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/1",
      }));
      await createAndPool("key-2", async () => ({
        session: asAgentSession(createMockAgentSession()),
        modelRuntime: asModelRuntime(createMockModelRuntime()),
        sessionDir: "/tmp/2",
      }));

      const keys = getPoolKeys();
      expect(keys).toHaveLength(2);
      expect(keys).toContain("key-1");
      expect(keys).toContain("key-2");
    });

    it("returns empty array when pool is empty", () => {
      expect(getPoolKeys()).toEqual([]);
    });
  });

  describe("clearPool", () => {
    it("disposes every session and model runtime", async () => {
      const session = createMockAgentSession();
      const modelRuntime = createMockModelRuntime();
      await createAndPool("user-1:session-1", async () => ({
        session: asAgentSession(session),
        modelRuntime: asModelRuntime(modelRuntime),
        sessionDir: "/tmp/1",
      }));

      await clearPool();

      expect(getPoolSize()).toBe(0);
      expect(session.dispose).toHaveBeenCalled();
      expect(modelRuntime.dispose).toHaveBeenCalled();
    });
  });

  describe("shutdown", () => {
    it("disposes all agents and model runtimes and clears pool", async () => {
      const session1 = createMockAgentSession();
      const session2 = createMockAgentSession();
      const runtime1 = createMockModelRuntime();
      const runtime2 = createMockModelRuntime();

      await createAndPool("user-1:session-1", async () => ({
        session: asAgentSession(session1),
        modelRuntime: asModelRuntime(runtime1),
        sessionDir: "/tmp/1",
      }));
      await createAndPool("user-2:session-2", async () => ({
        session: asAgentSession(session2),
        modelRuntime: asModelRuntime(runtime2),
        sessionDir: "/tmp/2",
      }));

      await shutdown();

      expect(getPoolSize()).toBe(0);
      expect(session1.dispose).toHaveBeenCalled();
      expect(session2.dispose).toHaveBeenCalled();
      expect(runtime1.dispose).toHaveBeenCalled();
      expect(runtime2.dispose).toHaveBeenCalled();
    });
  });
});
