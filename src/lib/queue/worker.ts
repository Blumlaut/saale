/* eslint-disable no-console */
import "dotenv/config";
import type { Job, Processor } from "bullmq";
import {
  CALENDAR_REMINDERS_JOB_NAME,
  CHAT_ARCHIVE_SWEEP_JOB_NAME,
  CODER_SWEEP_JOB_NAME,
  scheduleCalendarReminders,
  scheduleChatArchiveSweep,
  scheduleCoderSweep,
  createWorker,
  scheduleAllJobs,
  scheduleAllWatchers,
  scheduleOrphanCleanup,
  removeRetiredSchedulers,
  scheduleWatcherChatCleanup,
  WATCHER_CHAT_CLEANUP_JOB_NAME,
  WATCHER_TICK_JOB_NAME,
} from "@/lib/queue";
import { processJob } from "@/lib/queue/job-handler";
import { migrateWorkspaceIdentitiesOnBoot } from "@/lib/sandbox/legacy-identities";
import { cleanupOrphanedImages } from "@/lib/image-attachment";
import { sendCalendarReminders } from "@/lib/notifications/calendar-reminders";
import { MOBILE_PUSH_JOB_NAME, type PendingMobilePush } from "@/lib/push/deferred";
import { sendDeferredPush } from "@/lib/push/send";
import { registerTelegramWebhook, startTelegramDeliveryWatcher } from "@/lib/telegram";

/** How often to look for calendar events that are due a reminder (1 min) */
const CALENDAR_REMINDERS_INTERVAL_MINUTES = 1;

/** How often to scan for orphaned image files (30 min) */
const ORPHAN_CLEANUP_INTERVAL_MINUTES = 30;

/** Daily: the sweep repairs bookkeeping, and a day of drift costs nothing */
const CODER_SWEEP_PATTERN = "0 4 * * *";

/** Daily, before the workday: idle chats archive and expired ones go (03:30) */
const CHAT_ARCHIVE_SWEEP_PATTERN = "30 3 * * *";

/** How often to remove finished bot chats past their retention window (hourly) */
const WATCHER_CHAT_CLEANUP_INTERVAL_MINUTES = 60;

/** URL of the Next.js app (for job execution via API) */
const APP_URL = process.env.WORKER_APP_URL ?? "http://localhost:3000";
/** Shared secret for worker → app authentication */
const WORKER_API_KEY = process.env.WORKER_API_KEY ?? "";

/** Register the coder worktree sweep, reporting pruned v5 repeatable jobs. */
async function registerCoderSweep(): Promise<void> {
  const removed = await scheduleCoderSweep(CODER_SWEEP_PATTERN);
  for (const id of removed) {
    console.log(`[worker] Removed legacy repeatable job ${id}`);
  }
}

/** Register the chat archive sweep, reporting pruned v5 repeatable jobs. */
async function registerChatArchiveSweep(): Promise<void> {
  const removed = await scheduleChatArchiveSweep(CHAT_ARCHIVE_SWEEP_PATTERN);
  for (const id of removed) {
    console.log(`[worker] Removed legacy repeatable job ${id}`);
  }
}

/** Register the calendar reminder sweep, reporting pruned v5 repeatable jobs. */
async function registerCalendarReminders(): Promise<void> {
  const removed = await scheduleCalendarReminders(CALENDAR_REMINDERS_INTERVAL_MINUTES);
  for (const id of removed) {
    console.log(`[worker] Removed legacy repeatable job ${id}`);
  }
}

/** Register the watcher chat cleanup, reporting pruned v5 repeatable jobs. */
async function registerWatcherChatCleanup(): Promise<void> {
  const removed = await scheduleWatcherChatCleanup(WATCHER_CHAT_CLEANUP_INTERVAL_MINUTES);
  for (const id of removed) {
    console.log(`[worker] Removed legacy repeatable job ${id}`);
  }
}

/** Register the orphan cleanup scheduler, reporting pruned v5 repeatable jobs. */
async function registerOrphanCleanup(): Promise<void> {
  const removed = await scheduleOrphanCleanup(ORPHAN_CLEANUP_INTERVAL_MINUTES);
  for (const id of removed) {
    console.log(`[worker] Removed legacy repeatable job ${id}`);
  }
}

/**
 * Call the Next.js app's internal API from the worker.
 * The app handles all Pi-dependent logic (AI dispatch, run records, etc.).
 */
async function postToApp(path: string, payload: unknown): Promise<unknown> {
  const response = await fetch(`${APP_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-worker-key": WORKER_API_KEY,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`App call ${path} failed (${response.status}): ${text}`);
  }

  return response.json();
}

/**
 * Execute one watcher tick by calling the Next.js app's internal API.
 *
 * The tick needs the app's tool factories and the user's settings, and the app
 * is where the sandbox already runs for chats. the worker only schedules.
 */
async function executeWatcherTickViaApp(job: Job): Promise<unknown> {
  return postToApp("/api/automations/execute", {
    watcherId: (job.data as { watcherId?: string }).watcherId,
  });
}

/** Reconcile coder worktrees with their checkouts, and stop what deleted chats left running. */
async function executeCoderSweepViaApp(): Promise<unknown> {
  return postToApp("/api/coder/sweep", {});
}

/** Remind users about the calendar events that are about to start. */
async function executeCalendarReminders(): Promise<void> {
  const result = await sendCalendarReminders();
  if (result.due > 0) {
    console.log(
      `[worker] Calendar reminders: ${result.due} due, ${result.notified} notified of ${result.scanned} upcoming`,
    );
  }
}

/** Deliver a notification's phones' copy once its delay has passed. */
async function executeMobilePush(job: Job): Promise<void> {
  const { userId, payload, queuedAt } = job.data as Partial<PendingMobilePush>;
  if (!userId || !payload) {
    console.error(`[worker] Mobile push job ${job.id} carries no user or payload`);
    return;
  }

  const delivery = await sendDeferredPush(userId, payload, queuedAt);
  if (delivery.sent > 0) {
    console.log(`[worker] Deferred phone push for ${userId}: ${delivery.sent} device(s)`);
  }
}

/** Remove the bot chats whose work is finished and whose window has passed. */
async function executeWatcherChatCleanupViaApp(): Promise<unknown> {
  return postToApp("/api/automations/cleanup", {});
}

/** Archive the chats nobody wrote in, and delete the archived ones that expired. */
async function executeChatArchiveSweepViaApp(): Promise<unknown> {
  return postToApp("/api/chat/archive-sweep", {});
}

/**
 * Route jobs: everything that does not need a live chat runs here, and the
 * app's internal API is left for the work that does.
 */
function createJobRouter(): Processor {
  return async (job: Job) => {
    if (job.name === "cleanup_orphaned_images") {
      const deleted = await cleanupOrphanedImages();
      if (deleted > 0) {
        console.log(`[worker] Orphan cleanup: removed ${deleted} orphaned file(s)`);
      }
      return;
    }
    if (job.name === WATCHER_TICK_JOB_NAME) {
      return executeWatcherTickViaApp(job);
    }
    if (job.name === CODER_SWEEP_JOB_NAME) {
      return executeCoderSweepViaApp();
    }
    if (job.name === WATCHER_CHAT_CLEANUP_JOB_NAME) {
      return executeWatcherChatCleanupViaApp();
    }
    if (job.name === CHAT_ARCHIVE_SWEEP_JOB_NAME) {
      return executeChatArchiveSweepViaApp();
    }
    if (job.name === CALENDAR_REMINDERS_JOB_NAME) {
      return executeCalendarReminders();
    }
    if (job.name === MOBILE_PUSH_JOB_NAME) {
      return executeMobilePush(job);
    }
    // QueueTask work (mailbox refresh, AI extraction, …) has no UI to stream
    // into, so it runs in this process instead of being handed back to the app.
    return processJob(job);
  };
}

/**
 * Retry a function with exponential backoff until it succeeds.
 *
 * `attempts` bounds a step whose failure has another way forward, so the rest
 * of startup still runs instead of waiting on it forever.
 */
async function retryUntilSuccess(
  label: string,
  fn: () => Promise<void>,
  {
    maxDelay = 30_000,
    initialDelay = 3_000,
    attempts = Infinity,
  }: { maxDelay?: number; initialDelay?: number; attempts?: number } = {},
): Promise<void> {
  let delay = initialDelay;
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();
      console.log(`[worker] ${label}. ok`);
      return;
    } catch (err) {
      if (attempt >= attempts) throw err;
      console.error(
        `[worker] ${label} failed (${(err as Error).message}), retrying in ${delay / 1000}s...`,
      );
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, maxDelay);
    }
  }
}

async function main() {
  // Before the first job: a job that runs in a workspace still named by the old
  // scheme would create the new directory beside it. See the sandbox migration.
  await migrateWorkspaceIdentitiesOnBoot("worker");

  // Their job definitions were removed, so these schedulers only produce failures.
  for (const id of await removeRetiredSchedulers()) {
    console.log(`[worker] Removed retired job scheduler ${id}`);
  }

  console.log("[worker] Starting BullMQ worker...");
  console.log("");
  console.log("[worker] DATABASE_URL:", process.env.DATABASE_URL ? "set" : "missing");
  console.log("[worker] REDIS_URL:", process.env.REDIS_URL ?? "redis://localhost:6379");
  console.log("[worker] WORKER_APP_URL:", APP_URL);
  console.log("");

  const worker = createWorker(createJobRouter());

  worker.on("error", (err) => {
    console.error("[worker] Worker error:", err.message);
  });

  worker.on("failed", (job, err) => {
    console.error(`[worker] Job ${job?.id} failed:`, err.message);
  });

  worker.on("completed", (job) => {
    console.log(`[worker] Job ${job?.id} completed`);
  });

  console.log("[worker] Worker started, listening for jobs...");

  await retryUntilSuccess("Schedule all jobs", scheduleAllJobs);
  await retryUntilSuccess("Schedule watchers", scheduleAllWatchers);
  await retryUntilSuccess("Schedule orphan cleanup", registerOrphanCleanup);
  await retryUntilSuccess("Schedule coder worktree sweep", registerCoderSweep);
  await retryUntilSuccess("Schedule watcher chat cleanup", registerWatcherChatCleanup);
  await retryUntilSuccess("Schedule chat archive sweep", registerChatArchiveSweep);
  await retryUntilSuccess("Schedule calendar reminders", registerCalendarReminders);
  // A webhook needs a public HTTPS URL. When Telegram refuses ours, the bot
  // still works: the delivery watcher polls for updates instead.
  await retryUntilSuccess("Register Telegram webhook", registerTelegramWebhook, {
    attempts: 3,
  }).catch((err) => {
    console.error("[worker] Could not register the Telegram webhook:", err);
  });
  startTelegramDeliveryWatcher();

  process.on("SIGINT", async () => {
    console.log("[worker] Shutting down...");
    await worker.close();
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    console.log("[worker] Shutting down...");
    await worker.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("[worker] Failed to start:", err);
  process.exit(1);
});
