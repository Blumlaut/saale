/**
 * One pass over a chat cleanup queue at a time, plus the boot sweep that
 * restarts it. The archive and delete runners share the shape: a request joins
 * or starts a pass, and a timer retries one a restart left behind.
 *
 * The pass in flight lives on `globalThis` because Next builds a server module
 * into a bundle per route: a pass that one copy holds is invisible to the
 * timer in another, and two drains would then work the same marked chat at
 * once. The second would see the checkout the first is half done removing and
 * refuse it for work nobody committed.
 */

/** How often a sweep looks for what a restart left marked. */
const SWEEP_INTERVAL_MS = 30_000;

export interface ChatQueueRunner {
  /** Join the pass in flight, or start one. */
  run(): Promise<void>;
  /** Retry on a timer, for rows a previous process marked. */
  startSweep(): void;
}

const registry = globalThis as unknown as { saaleChatQueuePasses?: Map<string, Promise<void>> };
const passes = (registry.saaleChatQueuePasses ??= new Map<string, Promise<void>>());

/** The runner for one queue, named so every bundle copy shares its pass. */
export function createChatQueueRunner(name: string, drain: () => Promise<void>): ChatQueueRunner {
  const run = (): Promise<void> => {
    const inFlight = passes.get(name);
    if (inFlight) return inFlight;

    const pass = drain().finally(() => {
      if (passes.get(name) === pass) passes.delete(name);
    });
    passes.set(name, pass);
    return pass;
  };

  const startSweep = (): void => {
    const timer = setInterval(() => void run(), SWEEP_INTERVAL_MS);
    // A sweep is never a reason for the process to stay up.
    timer.unref();
  };

  return { run, startSweep };
}
