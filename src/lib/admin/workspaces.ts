/**
 * The workspace audit: what each sandbox holds on disk, what it is running, and
 * which directories no account owns.
 *
 * Sizes come from the volume, which is mounted in the app. Containers come from
 * `sandbox-exec`, which holds the Docker socket.
 *
 * A walk over the volume takes minutes, so its numbers live in Redis apart from
 * the request that shows them: a read answers from the last walk and a pass
 * starts behind the page. One walk runs per deployment, and a size is measured
 * again once it is {@link SIZE_STALE_AFTER_MS} old.
 */

import fs from "node:fs/promises";
import { prisma } from "@/lib/db";
import { countActiveSessionsByUser, getRedis } from "@/lib/redis";
import * as sandboxClient from "@/lib/sandbox/client";
import { parseIdentity, userIdentity } from "@/lib/sandbox/identity";
import { destroySandbox } from "@/lib/sandbox/teardown";
import { listWorkspaceIdentities, measureWorkspace } from "@/lib/sandbox/usage";
import { workspacesDir } from "@/lib/sandbox/workspace";

/** Whose workspace a directory is. */
export type WorkspaceKind = "user" | "orphan";

/** What a directory on the volume holds and is doing. */
export interface WorkspaceAuditRow {
  identity: string;
  kind: WorkspaceKind;
  /** Null for a directory no account owns. */
  owner: { name: string; detail: string; image: string | null } | null;
  /** Bytes on disk, null while no measurement has seen this identity. */
  bytes: number | null;
  container: "running" | "stopped" | "absent" | "unknown";
  /** Conversations generating right now. */
  running: number;
}

export interface WorkspaceAudit {
  rows: WorkspaceAuditRow[];
  /** The filesystem holding the volume: total and free bytes, null if it would not answer. */
  volume: { total: number; free: number } | null;
  /** When the sizes were taken, null before any measurement has finished. */
  measuredAt: number | null;
  measuring: boolean;
  /** The last measurement's failure, or null. */
  error: string | null;
}

/** A size is measured again once the last walk is this old. */
const SIZE_STALE_AFTER_MS = 6 * 60 * 60_000;

/** A failed walk is tried again this soon after it failed. */
const MEASURE_RETRY_AFTER_MS = 30 * 60_000;

/** `du` runs that may be in flight at once. Four keeps the disk's head still. */
const MEASURE_CONCURRENCY = 4;

/** How long the walk's lock outlives its last finished workspace. */
const MEASURE_LOCK_TTL_SECONDS = 15 * 60;

const SIZES_KEY = "admin:workspaces:sizes";
const MEASURE_ERROR_KEY = "admin:workspaces:error";
const MEASURE_LOCK_KEY = "admin:workspaces:measuring";

/** The last walk's numbers, and when it finished. */
export interface SizeCache {
  measuredAt: number | null;
  bytes: Record<string, number>;
}

/** When a walk failed, and what it said. */
interface MeasureFailure {
  message: string;
  at: number;
}

/** A cache blob from Redis, with anything malformed dropped. */
export function parseSizeCache(raw: string | null): SizeCache {
  if (!raw) return { measuredAt: null, bytes: {} };
  let parsed: { measuredAt?: unknown; bytes?: unknown };
  try {
    parsed = JSON.parse(raw) as { measuredAt?: unknown; bytes?: unknown };
  } catch (err) {
    console.error("Failed to parse the cached workspace sizes:", err);
    return { measuredAt: null, bytes: {} };
  }
  const bytes: Record<string, number> = {};
  if (parsed.bytes && typeof parsed.bytes === "object") {
    for (const [identity, value] of Object.entries(parsed.bytes as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) bytes[identity] = value;
    }
  }
  const measuredAt = typeof parsed.measuredAt === "number" ? parsed.measuredAt : null;
  return { measuredAt, bytes };
}

/** The walk this process is running, or null when it runs elsewhere or nowhere. */
let walking: Promise<void> | null = null;

/**
 * Measure the volume, unless a walk is already running.
 *
 * The promise settles as soon as the walk is owned, not when it ends: the page
 * keeps the cached numbers and polls while `measuring` is true.
 */
export async function startMeasurement(): Promise<void> {
  if (walking) return;
  if (!(await claimLock())) return;
  walking = runSweep().finally(() => {
    walking = null;
    void releaseLock();
  });
}

/** Start a walk when the cached sizes have aged out, or when the last one failed. */
export async function startMeasurementIfStale(): Promise<void> {
  const [cache, failure] = await Promise.all([readSizeCache(), readMeasureFailure()]);
  const fresh = cache.measuredAt !== null && Date.now() - cache.measuredAt < SIZE_STALE_AFTER_MS;
  if (fresh) return;
  if (failure && Date.now() - failure.at < MEASURE_RETRY_AFTER_MS) return;
  await startMeasurement();
}

/** Everything the audit page shows, from disk, database, Redis and the sandbox service. */
export async function getWorkspaceAudit(): Promise<WorkspaceAudit> {
  const dir = workspacesDir();
  const [identities, owners, containers, volume, cache, measuring, failure] = await Promise.all([
    listWorkspaceIdentities(dir),
    loadOwners(),
    loadContainers(),
    volumeSpace(dir),
    readSizeCache(),
    isMeasuring(),
    readMeasureFailure(),
  ]);

  const rows: WorkspaceAuditRow[] = identities.map((identity) => {
    const owner = owners.byIdentity.get(identity);
    return {
      identity,
      kind: owner ? "user" : "orphan",
      owner: owner ?? null,
      bytes: cache.bytes[identity] ?? null,
      container:
        containers.byIdentity.get(identity) ?? (containers.available ? "absent" : "unknown"),
      running: owners.runCounts.get(identity) ?? 0,
    };
  });

  // Largest first, with never-measured rows on top.
  rows.sort((a, b) => (b.bytes ?? Number.MAX_SAFE_INTEGER) - (a.bytes ?? Number.MAX_SAFE_INTEGER));

  return {
    rows,
    volume,
    measuredAt: cache.measuredAt,
    measuring,
    error: failure?.message ?? null,
  };
}

/**
 * Walk every workspace, reporting each size as it lands.
 *
 * A partial pass keeps what it measured and leaves the rest as they were, so a
 * walk killed by a deploy costs only the workspaces it had not reached.
 */
async function runSweep(): Promise<void> {
  try {
    const dir = workspacesDir();
    const listed = await listWorkspaceIdentities(dir);
    const cached = await readSizeCache();
    const bytes = { ...cached.bytes };
    let measured = 0;

    // Never-measured workspaces first: those are the rows showing nothing yet.
    const identities = [
      ...listed.filter((identity) => bytes[identity] === undefined),
      ...listed.filter((identity) => bytes[identity] !== undefined),
    ];

    await forEachLimited(identities, MEASURE_CONCURRENCY, async (identity) => {
      await keepLock();
      try {
        const size = await measureWorkspace(dir, identity);
        if (size === null) return;
        bytes[identity] = size;
        measured += 1;
        await writeSizeCache({ measuredAt: cached.measuredAt, bytes: { ...bytes } });
      } catch (err) {
        console.error(`Failed to measure the workspace ${identity}:`, err);
      }
    });

    if (identities.length > 0 && measured === 0) {
      throw new Error("No workspace could be measured");
    }

    const kept: Record<string, number> = {};
    for (const identity of identities) {
      const size = bytes[identity];
      if (size !== undefined) kept[identity] = size;
    }
    await writeSizeCache({ measuredAt: Date.now(), bytes: kept });
    await clearFailure();
  } catch (err) {
    await recordFailure(err);
  }
}

/** Run `task` for every item, at most `limit` of them at a time. */
async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      if (item !== undefined) await task(item);
    }
  });
  await Promise.all(workers);
}

/** Whether a walk is running, here or in another process. */
async function isMeasuring(): Promise<boolean> {
  try {
    return (await getRedis().get(MEASURE_LOCK_KEY)) !== null;
  } catch (err) {
    console.error("Failed to read the workspace measurement lock:", err);
    return false;
  }
}

async function claimLock(): Promise<boolean> {
  try {
    const claimed = await getRedis().set(
      MEASURE_LOCK_KEY,
      String(Date.now()),
      "EX",
      MEASURE_LOCK_TTL_SECONDS,
      "NX",
    );
    return claimed === "OK";
  } catch (err) {
    console.error("Failed to claim the workspace measurement lock:", err);
    return false;
  }
}

/** Hold the lock while a long workspace is being counted. */
async function keepLock(): Promise<void> {
  try {
    await getRedis().expire(MEASURE_LOCK_KEY, MEASURE_LOCK_TTL_SECONDS);
  } catch (err) {
    console.error("Failed to hold the workspace measurement lock:", err);
  }
}

async function releaseLock(): Promise<void> {
  try {
    await getRedis().del(MEASURE_LOCK_KEY);
  } catch (err) {
    console.error("Failed to release the workspace measurement lock:", err);
  }
}

async function readSizeCache(): Promise<SizeCache> {
  try {
    return parseSizeCache(await getRedis().get(SIZES_KEY));
  } catch (err) {
    console.error("Failed to read the cached workspace sizes:", err);
    return { measuredAt: null, bytes: {} };
  }
}

async function writeSizeCache(cache: SizeCache): Promise<void> {
  try {
    await getRedis().set(SIZES_KEY, JSON.stringify(cache));
  } catch (err) {
    console.error("Failed to cache the workspace sizes:", err);
  }
}

async function readMeasureFailure(): Promise<MeasureFailure | null> {
  try {
    const raw = await getRedis().get(MEASURE_ERROR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MeasureFailure>;
    if (typeof parsed.message !== "string" || typeof parsed.at !== "number") return null;
    return { message: parsed.message, at: parsed.at };
  } catch (err) {
    console.error("Failed to read the workspace measurement failure:", err);
    return null;
  }
}

async function recordFailure(err: unknown): Promise<void> {
  console.error("Failed to measure the workspaces volume:", err);
  const failure: MeasureFailure = {
    message: err instanceof Error ? err.message : "Measurement failed",
    at: Date.now(),
  };
  try {
    await getRedis().set(MEASURE_ERROR_KEY, JSON.stringify(failure));
  } catch (writeErr) {
    console.error("Failed to record the workspace measurement failure:", writeErr);
  }
}

async function clearFailure(): Promise<void> {
  try {
    await getRedis().del(MEASURE_ERROR_KEY);
  } catch (err) {
    console.error("Failed to clear the workspace measurement failure:", err);
  }
}

/** Who an identity belongs to. */
interface WorkspaceOwner {
  name: string;
  detail: string;
  image: string | null;
}

interface LoadedOwners {
  byIdentity: Map<string, WorkspaceOwner>;
  /** Generations running right now, keyed by identity. */
  runCounts: Map<string, number>;
}

/** Owners from the database, and how much of their work is live. */
async function loadOwners(): Promise<LoadedOwners> {
  const byIdentity = new Map<string, WorkspaceOwner>();
  const runCounts = new Map<string, number>();

  const [users, active] = await Promise.all([
    prisma.user.findMany({ select: { id: true, name: true, email: true, image: true } }),
    countActiveSessionsByUser(),
  ]);

  for (const user of users) {
    const identity = userIdentity(user.id);
    byIdentity.set(identity, {
      name: user.name ?? user.email,
      detail: user.email,
      image: user.image,
    });
    runCounts.set(identity, active.get(user.id) ?? 0);
  }

  return { byIdentity, runCounts };
}

interface LoadedContainers {
  byIdentity: Map<string, "running" | "stopped">;
  /** False when the sandbox service is not configured or did not answer. */
  available: boolean;
}

async function loadContainers(): Promise<LoadedContainers> {
  const byIdentity = new Map<string, "running" | "stopped">();
  if (!sandboxClient.isConfigured()) return { byIdentity, available: false };
  try {
    for (const container of await sandboxClient.listContainers()) {
      byIdentity.set(container.identity, container.state === "running" ? "running" : "stopped");
    }
    return { byIdentity, available: true };
  } catch (err) {
    // Sizes still render; the container column reads `unknown`.
    console.error("Failed to list sandbox containers:", err);
    return { byIdentity, available: false };
  }
}

/** Total and free bytes of the filesystem the volume lives on. */
async function volumeSpace(dir: string): Promise<{ total: number; free: number } | null> {
  try {
    const stats = await fs.statfs(dir);
    return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize };
  } catch (err) {
    console.error(`Failed to read the filesystem stats of ${dir}:`, err);
    return null;
  }
}

/** Removing a directory that an account still owns is refused. */
export class WorkspaceOwnedError extends Error {
  constructor(identity: string) {
    super(`${identity} belongs to an account, so only its container can be reset`);
    this.name = "WorkspaceOwnedError";
  }
}

/** Forget one identity's size, so the next read asks for a fresh measurement. */
async function forgetMeasurement(identity: string): Promise<void> {
  const cache = await readSizeCache();
  delete cache.bytes[identity];
  await writeSizeCache(cache);
}

/** Remove a workspace's container. Its files stay, and the next command builds a new one. */
export async function removeWorkspaceContainer(identity: string): Promise<void> {
  const parsed = parseIdentity(identity);
  if (!sandboxClient.isConfigured()) throw new Error("SANDBOX_URL is not set");
  await sandboxClient.removeContainer(parsed);
}

/**
 * Delete a directory no account owns, and the container beside it.
 *
 * Ownership is checked again here: the page that offered this may be a minute
 * old.
 */
export async function deleteOrphanWorkspace(identity: string): Promise<void> {
  const parsed = parseIdentity(identity);
  if (await isOwned(parsed)) throw new WorkspaceOwnedError(parsed);
  await destroySandbox(parsed);
  await forgetMeasurement(parsed);
}

/** Whether some account's workspace this identity is. */
async function isOwned(identity: string): Promise<boolean> {
  const users = await prisma.user.findMany({ select: { id: true } });
  return users.some((user) => userIdentity(user.id) === identity);
}
