/**
 * One pass over a chat cleanup queue at a time, plus the boot sweep that
 * restarts it. The archive and delete runners share the shape: a request joins
 * or starts a pass, and a timer retries one a restart left behind.
 */

/** How often a sweep looks for what a restart left marked. */
const SWEEP_INTERVAL_MS = 30_000;

export interface ChatQueueRunner {
  /** Join the pass in flight, or start one. */
  run(): Promise<void>;
  /** Retry on a timer, for rows a previous process marked. */
  startSweep(): void;
}

export function createChatQueueRunner(drain: () => Promise<void>): ChatQueueRunner {
  let running: Promise<void> | null = null;

  const run = (): Promise<void> => {
    running ??= drain().finally(() => {
      running = null;
    });
    return running;
  };

  const startSweep = (): void => {
    const timer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
    // A sweep is never a reason for the process to stay up.
    timer.unref();
  };

  return { run, startSweep };
}
