/**
 * One deadline for an archive, shared by every command it runs.
 *
 * An archive walks a checkout, removes it and sweeps what the chat left
 * running, all in the user's container. Each step asks what is left of the one
 * budget instead of carrying a timeout of its own, so a slow step cannot add
 * minutes to the ones before it.
 */

/** How long one archive may take before every step has run out of time. */
export const ARCHIVE_TIMEOUT_MS = 15 * 60 * 1000;

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;

/** The archive ran past the time it was allowed. */
export class CleanupTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(
      `This took longer than ${Math.round(timeoutMs / MS_PER_MINUTE)} minutes and was stopped.`,
    );
    this.name = "CleanupTimeoutError";
  }
}

/** What is left of an archive's deadline, for the step about to run. */
export interface CleanupBudget {
  /** Whole seconds left; throws once the deadline has passed. */
  secondsLeft(): number;
}

/** Start the one deadline an archive's steps share. */
export function startCleanupBudget(timeoutMs: number = ARCHIVE_TIMEOUT_MS): CleanupBudget {
  const deadline = Date.now() + timeoutMs;
  return {
    secondsLeft: () => {
      const seconds = Math.ceil((deadline - Date.now()) / MS_PER_SECOND);
      if (seconds <= 0) throw new CleanupTimeoutError(timeoutMs);
      return seconds;
    },
  };
}
