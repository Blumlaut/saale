import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUsers: vi.fn(),
  destroySandbox: vi.fn(),
  listIdentities: vi.fn(),
  measureWorkspace: vi.fn(),
  listContainers: vi.fn(),
  isConfigured: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findMany: (...args: unknown[]) => mocks.findUsers(...args) },
  },
}));

vi.mock("@/lib/redis", () => import("../../helpers/in-memory-redis"));

// The audit measures the volume, which is not mounted in a test run.
vi.mock("@/lib/sandbox/usage", () => ({
  listWorkspaceIdentities: (...args: unknown[]) => mocks.listIdentities(...args),
  measureWorkspace: (...args: unknown[]) => mocks.measureWorkspace(...args),
}));

vi.mock("@/lib/sandbox/workspace", () => ({
  workspacesDir: () => "/w",
}));

vi.mock("@/lib/sandbox/client", () => ({
  isConfigured: () => mocks.isConfigured(),
  listContainers: (...args: unknown[]) => mocks.listContainers(...args),
  removeContainer: vi.fn(),
}));

// The real teardown deletes a directory on the mounted volume.
vi.mock("@/lib/sandbox/teardown", () => ({
  destroySandbox: (...args: unknown[]) => mocks.destroySandbox(...args),
}));

import {
  deleteOrphanWorkspace,
  getWorkspaceAudit,
  parseSizeCache,
  startMeasurement,
  startMeasurementIfStale,
  WorkspaceOwnedError,
} from "@/lib/admin/workspaces";
import { getRedis, resetMockRedis } from "../../helpers/in-memory-redis";
import { InvalidSandboxIdentityError, userIdentity } from "@/lib/sandbox/identity";

const USER_ID = "cmvpiak9i00000ro80zbkka6p";
const ORPHAN = "user-9f2c1b7d4e88";
const OWNER = userIdentity(USER_ID);

const SIZES_KEY = "admin:workspaces:sizes";
const LOCK_KEY = "admin:workspaces:measuring";

const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  resetMockRedis();
  mocks.findUsers.mockResolvedValue([
    { id: USER_ID, name: "Ada", email: "ada@example.com", image: null },
  ]);
  mocks.destroySandbox.mockResolvedValue(undefined);
  mocks.listIdentities.mockResolvedValue([OWNER]);
  mocks.measureWorkspace.mockResolvedValue(5_000_000);
  mocks.isConfigured.mockReturnValue(false);
  mocks.listContainers.mockResolvedValue([]);
});

describe("deleteOrphanWorkspace", () => {
  it("removes a directory no account claims", async () => {
    await deleteOrphanWorkspace(ORPHAN);

    expect(mocks.destroySandbox).toHaveBeenCalledWith(ORPHAN);
  });

  it("refuses the directory of an account that still exists", async () => {
    // The page that offered the delete can be a minute old.
    await expect(deleteOrphanWorkspace(OWNER)).rejects.toThrow(WorkspaceOwnedError);
    expect(mocks.destroySandbox).not.toHaveBeenCalled();
  });

  it("refuses a string that names no workspace at all", async () => {
    await expect(deleteOrphanWorkspace("../../etc")).rejects.toThrow(InvalidSandboxIdentityError);
    expect(mocks.destroySandbox).not.toHaveBeenCalled();
  });

  it("forgets the removed workspace's size", async () => {
    await getRedis().set(
      SIZES_KEY,
      JSON.stringify({ measuredAt: Date.now(), bytes: { [ORPHAN]: 9_000_000 } }),
    );

    await deleteOrphanWorkspace(ORPHAN);

    expect(parseSizeCache(await getRedis().get(SIZES_KEY)).bytes).toEqual({});
  });
});

describe("getWorkspaceAudit", () => {
  it("answers from the cached sizes without walking the volume", async () => {
    await getRedis().set(
      SIZES_KEY,
      JSON.stringify({ measuredAt: 1_000, bytes: { [OWNER]: 42_000_000 } }),
    );

    const audit = await getWorkspaceAudit();

    expect(mocks.measureWorkspace).not.toHaveBeenCalled();
    expect(audit.measuredAt).toBe(1_000);
    expect(audit.rows).toEqual([
      {
        identity: OWNER,
        kind: "user",
        owner: { name: "Ada", detail: "ada@example.com", image: null },
        bytes: 42_000_000,
        container: "unknown",
        running: 0,
      },
    ]);
  });

  it("shows a size as unknown until a measurement has seen it", async () => {
    const audit = await getWorkspaceAudit();

    expect(audit.rows[0]?.bytes).toBeNull();
    expect(audit.measuredAt).toBeNull();
  });

  it("counts live generations from the heartbeat keys", async () => {
    await getRedis().set(`chat:gen_active:${USER_ID}:session-a`, "1");
    await getRedis().set(`chat:gen_active:${USER_ID}:session-b`, "1");
    await getRedis().set("chat:gen_active:someone-else:session-c", "1");

    const audit = await getWorkspaceAudit();

    expect(audit.rows[0]?.running).toBe(2);
  });

  it("names a directory no account owns as an orphan", async () => {
    mocks.listIdentities.mockResolvedValue([OWNER, ORPHAN]);

    const audit = await getWorkspaceAudit();

    expect(audit.rows.map((row) => [row.identity, row.kind])).toEqual(
      expect.arrayContaining([
        [ORPHAN, "orphan"],
        [OWNER, "user"],
      ]),
    );
  });

  it("reads container state from the sandbox service", async () => {
    mocks.isConfigured.mockReturnValue(true);
    mocks.listContainers.mockResolvedValue([{ identity: OWNER, state: "running" }]);

    const audit = await getWorkspaceAudit();

    expect(audit.rows[0]?.container).toBe("running");
  });
});

describe("startMeasurement", () => {
  /** A walk answers at once and reports from memory, so tests wait for its lock to go. */
  async function settled(): Promise<void> {
    await vi.waitFor(async () => expect(await getRedis().get(LOCK_KEY)).toBeNull());
  }

  it("measures every workspace and caches the sizes", async () => {
    await startMeasurement();
    await settled();

    expect(mocks.measureWorkspace).toHaveBeenCalledWith("/w", OWNER);
    const cache = parseSizeCache(await getRedis().get(SIZES_KEY));
    expect(cache.bytes).toEqual({ [OWNER]: 5_000_000 });
    expect(cache.measuredAt).not.toBeNull();
  });

  it("leaves a workspace that could not be measured at its old size", async () => {
    await getRedis().set(SIZES_KEY, JSON.stringify({ measuredAt: 1_000, bytes: { [OWNER]: 1 } }));
    mocks.measureWorkspace.mockRejectedValue(new Error("du timed out"));

    await startMeasurement();
    await settled();

    const cache = parseSizeCache(await getRedis().get(SIZES_KEY));
    expect(cache.bytes).toEqual({ [OWNER]: 1 });
    expect(await getRedis().get("admin:workspaces:error")).toContain(
      "No workspace could be measured",
    );
  });

  it("keeps a partial walk and retries it on the next pass", async () => {
    mocks.listIdentities.mockResolvedValue([OWNER, ORPHAN]);
    mocks.measureWorkspace.mockImplementation(async (_dir: string, identity: string) => {
      if (identity === ORPHAN) throw new Error("du timed out");
      return 5_000_000;
    });

    await startMeasurement();
    await settled();

    const cache = parseSizeCache(await getRedis().get(SIZES_KEY));
    expect(cache.bytes).toEqual({ [OWNER]: 5_000_000 });
    expect(cache.measuredAt).not.toBeNull();
  });

  it("stays out of a walk another process holds", async () => {
    await getRedis().set(LOCK_KEY, String(Date.now()));

    await startMeasurement();

    expect(mocks.measureWorkspace).not.toHaveBeenCalled();
  });
});

describe("startMeasurementIfStale", () => {
  async function settled(): Promise<void> {
    await vi.waitFor(async () => expect(await getRedis().get(LOCK_KEY)).toBeNull());
  }

  it("measures when the sizes were never taken", async () => {
    await startMeasurementIfStale();
    await settled();

    expect(mocks.measureWorkspace).toHaveBeenCalled();
  });

  it("leaves a fresh measurement alone", async () => {
    await getRedis().set(
      SIZES_KEY,
      JSON.stringify({ measuredAt: Date.now() - HOUR, bytes: { [OWNER]: 42 } }),
    );

    await startMeasurementIfStale();

    expect(mocks.measureWorkspace).not.toHaveBeenCalled();
  });

  it("measures again once the sizes are six hours old", async () => {
    await getRedis().set(
      SIZES_KEY,
      JSON.stringify({ measuredAt: Date.now() - 7 * HOUR, bytes: { [OWNER]: 42 } }),
    );

    await startMeasurementIfStale();
    await settled();

    expect(mocks.measureWorkspace).toHaveBeenCalled();
  });

  it("waits before retrying a walk that just failed", async () => {
    await getRedis().set(
      "admin:workspaces:error",
      JSON.stringify({ message: "du exited with 2", at: Date.now() - 60_000 }),
    );

    await startMeasurementIfStale();

    expect(mocks.measureWorkspace).not.toHaveBeenCalled();
  });
});
