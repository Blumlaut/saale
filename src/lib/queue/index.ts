import { Queue, Worker, type JobSchedulerJson, type Processor } from "bullmq";
import { prisma } from "@/lib/db";
import { newId } from "@/lib/ids";

// ─── Connection ──────────────────────────────────────────────────────────────

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

/**
 * Get a BullMQ connection (uses Redis URL string to avoid ioredis version conflicts).
 */
export function getConnection(): string {
  return REDIS_URL;
}

// ─── Shared Queue ────────────────────────────────────────────────────────────

const QUEUE_NAME = "saale-jobs";
let _queue: Queue | null = null;

/**
 * Get the shared BullMQ queue (singleton to avoid connection leaks).
 * All jobs share one queue; entries are differentiated by taskId in job data.
 */
export function getQueue(): Queue {
  if (!_queue) {
    _queue = new Queue(QUEUE_NAME, {
      connection: { url: getConnection() },
    });
  }
  return _queue;
}

// ─── Job Run Tracking ────────────────────────────────────────────────────────

export async function addJobRun(
  taskId: string,
  status: "pending" | "running" | "completed" | "error",
  input?: string,
): Promise<{ id: string }> {
  const run = await prisma.taskRun.create({
    data: {
      id: newId(),
      taskId,
      status,
      ...(input ? { input } : {}),
      startedAt: status === "running" ? new Date() : null,
      completedAt: status === "completed" || status === "error" ? new Date() : null,
    },
  });
  return { id: run.id };
}

export async function updateJobRun(
  runId: string,
  data: {
    status?: "pending" | "running" | "completed" | "error";
    output?: string;
    error?: string;
    startedAt?: Date;
    completedAt?: Date;
  },
): Promise<void> {
  await prisma.taskRun.update({
    where: { id: runId },
    data,
  });
}

/** Runs kept per task. The runs panel and the job tools read the newest 10–20. */
export const TASK_RUN_HISTORY_LIMIT = 50;

/** Drop all but the most recent {@link TASK_RUN_HISTORY_LIMIT} runs of a task. */
export async function pruneTaskRuns(taskId: string): Promise<void> {
  const keep = await prisma.taskRun.findMany({
    where: { taskId },
    orderBy: { createdAt: "desc" },
    take: TASK_RUN_HISTORY_LIMIT,
    select: { id: true, createdAt: true },
  });

  if (keep.length < TASK_RUN_HISTORY_LIMIT) return;

  // Cut by age, not by the ids read: a run started after this read is newer
  // than the oldest kept one and must survive.
  const oldestKept = keep[keep.length - 1]!;
  await prisma.taskRun.deleteMany({
    where: { taskId, createdAt: { lt: oldestKept.createdAt } },
  });
}

// ─── Worker creation ─────────────────────────────────────────────────────────

/**
 * Create a BullMQ worker for the shared job queue.
 * @param processHandler - Job processing function (lazy-loaded to avoid Pi imports at startup)
 * @param concurrency - Number of concurrent jobs
 */
export function createWorker(processHandler: Processor, concurrency = 5): Worker {
  return new Worker(QUEUE_NAME, processHandler, {
    connection: { url: getConnection() },
    concurrency,
    limiter: {
      max: 10,
      duration: 60000,
    },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 50 },
  });
}

// ─── Schedule jobs from DB ──────────────────────────────────────────────────

// ─── QueueTask (legacy jobs) scheduling ────────────────────────────────────

/** BullMQ scheduler key for a QueueTask (legacy scheduled job). */
export function queueTaskSchedulerId(jobId: string): string {
  return `scheduled-${jobId}`;
}

/**
 * Schedule a QueueTask as a BullMQ job scheduler. the v6 replacement for
 * repeatable jobs. Only schedules when the job is enabled and its config has a
 * cronExpression.
 */
export async function scheduleQueueTask(job: {
  id: string;
  type: string;
  enabled: boolean;
  modelId: string | null;
  config: string;
}): Promise<void> {
  if (!job.enabled) return;

  const config = JSON.parse(job.config) as Record<string, unknown>;
  if (!config.cronExpression) return;

  await getQueue().upsertJobScheduler(
    queueTaskSchedulerId(job.id),
    { pattern: config.cronExpression as string, tz: "UTC" },
    { name: "execute", data: { ...config, taskId: job.id, type: job.type, modelId: job.modelId } },
  );
}

/** Remove the BullMQ repeatable scheduler for a QueueTask. */
export async function unscheduleQueueTask(jobId: string): Promise<void> {
  const schedulerId = queueTaskSchedulerId(jobId);
  await getQueue()
    .removeJobScheduler(schedulerId)
    .catch((err) => {
      console.error(`Failed to remove job scheduler ${schedulerId}:`, err);
    });
}

/**
 * (Re)sync a QueueTask's schedule with its current state.
 * Removes the existing scheduler, then re-adds one if the job is enabled and
 * its config has a cronExpression. Use after create/update: removing first is
 * what turns a disabled or cron-less job back into "not scheduled".
 */
export async function syncQueueTaskSchedule(job: {
  id: string;
  type: string;
  enabled: boolean;
  modelId: string | null;
  config: string;
}): Promise<void> {
  await unscheduleQueueTask(job.id);
  await scheduleQueueTask(job);
}

/**
 * Trigger a one-off manual run of a QueueTask: records the TaskRun and
 * enqueues a non-repeatable "execute" job. Returns the run id.
 */
export async function triggerQueueTaskRun(job: {
  id: string;
  type: string;
  modelId: string | null;
  config: string;
}): Promise<{ runId: string }> {
  const config = JSON.parse(job.config) as Record<string, unknown>;
  const run = await addJobRun(job.id, "pending", JSON.stringify(config));

  await getQueue().add(
    "execute",
    { ...config, taskId: job.id, runId: run.id, type: job.type, modelId: job.modelId },
    {
      jobId: `manual-${job.id}-${Date.now()}`,
      removeOnComplete: false,
      removeOnFail: 100,
    },
  );

  return { runId: run.id };
}

/**
 * Schedule all enabled jobs from the database into BullMQ.
 * Call this on server startup.
 */
export async function scheduleAllJobs(): Promise<void> {
  const jobs = await prisma.queueTask.findMany({
    where: { enabled: true },
    select: {
      id: true,
      type: true,
      enabled: true,
      modelId: true,
      config: true,
    },
  });

  for (const job of jobs) {
    try {
      await scheduleQueueTask(job);
    } catch (err) {
      console.error(`Failed to schedule job ${job.id}: ${(err as Error).message}`);
    }
  }
}

// ─── Script watcher scheduling ──────────────────────────────────────────────

/** BullMQ scheduler key namespace for script watchers. */
const WATCHER_SCHEDULER_PREFIX = "watcher-scheduled-";

/** Job name the watcher schedulers enqueue. */
export const WATCHER_TICK_JOB_NAME = "watcher_tick";

/** Scheduler id for a watcher. */
export function watcherSchedulerId(watcherId: string): string {
  return `${WATCHER_SCHEDULER_PREFIX}${watcherId}`;
}

/** The scheduling-relevant fields of an automation. */
export interface WatcherSchedule {
  id: string;
  enabled: boolean;
  cronExpression: string | null;
}

/**
 * Schedule an automation's ticks.
 *
 * Cron granularity is one minute, which is also the fastest an automation can
 * poll: the tick itself is a sandbox run, not a model call, but there is no
 * point polling faster than the queue can schedule. An automation with no
 * expression has no schedule at all and only runs when started by hand.
 */
export async function scheduleWatcher(watcher: WatcherSchedule): Promise<void> {
  if (!watcher.enabled || !watcher.cronExpression) return;

  await getQueue().upsertJobScheduler(
    watcherSchedulerId(watcher.id),
    { pattern: watcher.cronExpression, tz: "UTC" },
    { name: WATCHER_TICK_JOB_NAME, data: { watcherId: watcher.id } },
  );
}

/** Remove an automation's tick scheduler. */
export async function unscheduleWatcher(watcherId: string): Promise<void> {
  const schedulerId = watcherSchedulerId(watcherId);
  await getQueue()
    .removeJobScheduler(schedulerId)
    .catch((err) => {
      console.error(`Failed to remove watcher scheduler ${schedulerId}:`, err);
    });
}

/**
 * (Re)sync an automation's schedule with its current state. Use after
 * create/update. a changed cron needs the old scheduler gone first, or both
 * patterns would fire.
 */
export async function syncWatcherSchedule(watcher: WatcherSchedule): Promise<void> {
  await unscheduleWatcher(watcher.id);
  await scheduleWatcher(watcher);
}

/**
 * Schedule every enabled automation. Call on worker startup. Disabled ones are
 * unscheduled rather than skipped, so an automation switched off while the
 * worker was down does not resume ticking on boot.
 */
export async function scheduleAllWatchers(): Promise<void> {
  const watchers = await prisma.scriptWatcher.findMany({
    select: { id: true, enabled: true, cronExpression: true },
  });

  for (const watcher of watchers) {
    try {
      await syncWatcherSchedule(watcher);
    } catch (err) {
      console.error(`Failed to schedule watcher ${watcher.id}:`, (err as Error).message);
    }
  }
}

// ─── Orphaned image cleanup ─────────────────────────────────────────────────

/** Job scheduler id of the orphaned-image cleanup. */
export const ORPHAN_CLEANUP_SCHEDULER_ID = "cleanup-orphaned-images";

/** Job name the orphaned-image cleanup scheduler enqueues. */
export const ORPHAN_CLEANUP_JOB_NAME = "cleanup_orphaned_images";

/**
 * Register the orphaned-image cleanup job scheduler.
 *
 * @param intervalMinutes - How often to scan for orphaned image files
 * @returns Scheduler ids removed while cleaning up legacy repeatable jobs
 */
export async function scheduleOrphanCleanup(intervalMinutes: number): Promise<string[]> {
  const queue = getQueue();
  const removed = await removeLegacyRepeatableJobs(
    queue,
    ORPHAN_CLEANUP_JOB_NAME,
    ORPHAN_CLEANUP_SCHEDULER_ID,
  );

  await queue.upsertJobScheduler(
    ORPHAN_CLEANUP_SCHEDULER_ID,
    { pattern: `*/${intervalMinutes} * * * *`, tz: "UTC" },
    { name: ORPHAN_CLEANUP_JOB_NAME, data: {} },
  );

  return removed;
}

// ─── Coder worktree sweep ──────────────────────────────────────────────────

/** Job scheduler id of the coder worktree sweep. */
export const CODER_SWEEP_SCHEDULER_ID = "coder-worktree-sweep";

/** Job name the coder worktree sweep scheduler enqueues. */
export const CODER_SWEEP_JOB_NAME = "coder_worktree_sweep";

/**
 * Register the sweep that stops what a deleted chat left running.
 *
 * @param pattern - Cron pattern for the pass
 * @returns Scheduler ids removed while cleaning up legacy repeatable jobs
 */
export async function scheduleCoderSweep(pattern: string): Promise<string[]> {
  const queue = getQueue();
  const removed = await removeLegacyRepeatableJobs(
    queue,
    CODER_SWEEP_JOB_NAME,
    CODER_SWEEP_SCHEDULER_ID,
  );

  await queue.upsertJobScheduler(
    CODER_SWEEP_SCHEDULER_ID,
    { pattern, tz: "UTC" },
    { name: CODER_SWEEP_JOB_NAME, data: {} },
  );

  return removed;
}

// ─── Calendar reminders ────────────────────────────────────────────────────

/** Job scheduler id of the calendar reminder sweep. */
export const CALENDAR_REMINDERS_SCHEDULER_ID = "calendar-reminders";

/** Job name the calendar reminder sweep scheduler enqueues. */
export const CALENDAR_REMINDERS_JOB_NAME = "calendar_reminders";

/**
 * Register the sweep that pushes reminders for upcoming calendar events.
 *
 * A minute apart, because a reminder is only useful close to the event, and the
 * sweep reads an indexed slice of the calendar.
 *
 * @param intervalMinutes - How often to look for events that are due
 * @returns Scheduler ids removed while cleaning up legacy repeatable jobs
 */
export async function scheduleCalendarReminders(intervalMinutes: number): Promise<string[]> {
  const queue = getQueue();
  const removed = await removeLegacyRepeatableJobs(
    queue,
    CALENDAR_REMINDERS_JOB_NAME,
    CALENDAR_REMINDERS_SCHEDULER_ID,
  );

  await queue.upsertJobScheduler(
    CALENDAR_REMINDERS_SCHEDULER_ID,
    { pattern: `*/${intervalMinutes} * * * *`, tz: "UTC" },
    { name: CALENDAR_REMINDERS_JOB_NAME, data: {} },
  );

  return removed;
}

// ─── Watcher chat retention ────────────────────────────────────────────────

/** Job scheduler id of the watcher chat cleanup. */
export const WATCHER_CHAT_CLEANUP_SCHEDULER_ID = "watcher-chat-cleanup";

/** Job name the watcher chat cleanup scheduler enqueues. */
export const WATCHER_CHAT_CLEANUP_JOB_NAME = "watcher_chat_cleanup";

/**
 * Register the cleanup that removes finished per-fire bot chats.
 *
 * Hourly: a chat is only removed once its retention window has passed and its
 * work is somewhere else, so the exact minute it happens does not matter.
 *
 * @param intervalMinutes - How often to look
 * @returns Scheduler ids removed while cleaning up legacy repeatable jobs
 */
export async function scheduleWatcherChatCleanup(intervalMinutes: number): Promise<string[]> {
  const queue = getQueue();
  const removed = await removeLegacyRepeatableJobs(
    queue,
    WATCHER_CHAT_CLEANUP_JOB_NAME,
    WATCHER_CHAT_CLEANUP_SCHEDULER_ID,
  );

  await queue.upsertJobScheduler(
    WATCHER_CHAT_CLEANUP_SCHEDULER_ID,
    { pattern: `*/${intervalMinutes} * * * *`, tz: "UTC" },
    { name: WATCHER_CHAT_CLEANUP_JOB_NAME, data: {} },
  );

  return removed;
}

/** Job scheduler id of the chat archive sweep. */
export const CHAT_ARCHIVE_SWEEP_SCHEDULER_ID = "chat-archive-sweep";

/** Job name the chat archive sweep scheduler enqueues. */
export const CHAT_ARCHIVE_SWEEP_JOB_NAME = "chat_archive_sweep";

/**
 * Register the daily pass that archives idle chats and deletes the expired ones.
 *
 * @param pattern - Cron pattern for the pass
 * @returns Scheduler ids removed while cleaning up legacy repeatable jobs
 */
export async function scheduleChatArchiveSweep(pattern: string): Promise<string[]> {
  const queue = getQueue();
  const removed = await removeLegacyRepeatableJobs(
    queue,
    CHAT_ARCHIVE_SWEEP_JOB_NAME,
    CHAT_ARCHIVE_SWEEP_SCHEDULER_ID,
  );

  await queue.upsertJobScheduler(
    CHAT_ARCHIVE_SWEEP_SCHEDULER_ID,
    { pattern, tz: "UTC" },
    { name: CHAT_ARCHIVE_SWEEP_JOB_NAME, data: {} },
  );

  return removed;
}

/**
 * Remove BullMQ v5 repeatable jobs that v6 treats as job schedulers of their own.
 *
 * v5 stored repeatable jobs in the same ZSET that v6 reads as job schedulers.
 * Entries created with an explicit `repeat.key` keep working. the key is the
 * scheduler id, so `removeJobScheduler` still finds it. but a keyless one got
 * an md5 key that v6 adopts as a separate scheduler, firing alongside the
 * scheduler that replaced it. Filtering by job name and keeping the current
 * scheduler id makes this idempotent.
 *
 * @returns The scheduler ids that were removed
 */
function removeLegacyRepeatableJobs(
  queue: Queue,
  jobName: string,
  keepSchedulerId: string,
): Promise<string[]> {
  return removeSchedulers(
    queue,
    `the legacy repeatable jobs for ${jobName}`,
    (scheduler) => scheduler.name === jobName && scheduler.key !== keepSchedulerId,
  );
}

/** Scheduler id prefix of the agent job definition that automations replaced. */
const RETIRED_AGENT_SCHEDULER_PREFIX = "agent-scheduled-";

/** Job names whose schedulers outlived the feature that registered them. */
const RETIRED_JOB_NAMES: readonly string[] = ["council_sweep"];

/**
 * Remove the schedulers nothing handles any more.
 *
 * The agent job definitions that automations replaced, and the council sweep
 * that went with its feature: each would fail on every run.
 *
 * @returns The scheduler ids that were removed
 */
export function removeRetiredSchedulers(): Promise<string[]> {
  return removeSchedulers(
    getQueue(),
    "the retired job schedulers",
    (scheduler) =>
      scheduler.key.startsWith(RETIRED_AGENT_SCHEDULER_PREFIX) ||
      RETIRED_JOB_NAMES.includes(scheduler.name),
  );
}

/**
 * Remove every job scheduler the match accepts, keeping none of them.
 *
 * The repeat-set member is the scheduler id: `getJobSchedulers()` reports it as
 * `key` (bullmq 6 leaves `id` unset) and that is what removal takes.
 *
 * @returns The scheduler ids that were removed
 */
async function removeSchedulers(
  queue: Queue,
  label: string,
  match: (scheduler: JobSchedulerJson) => boolean,
): Promise<string[]> {
  let schedulers;
  try {
    schedulers = await queue.getJobSchedulers();
  } catch (err) {
    console.error(`Failed to list BullMQ job schedulers while pruning ${label}:`, err);
    return [];
  }

  const removed: string[] = [];
  for (const scheduler of schedulers) {
    if (!match(scheduler)) continue;

    try {
      await queue.removeJobScheduler(scheduler.key);
      removed.push(scheduler.key);
    } catch (err) {
      console.error(`Failed to remove BullMQ job scheduler ${scheduler.key}:`, err);
    }
  }

  return removed;
}
