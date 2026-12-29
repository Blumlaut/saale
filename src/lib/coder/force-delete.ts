/**
 * The confirmation contract for deletes that can lose uncommitted work.
 *
 * The server answers a refusal with a code, the dialog turns it into a second
 * question, and the retry sends `force`. Everything that decides is here, so a
 * new delete path only has to pass the flag along.
 */

/** The checkout was kept. a confirmed delete discards it anyway. */
export const WORKTREE_KEPT_CODE = "worktree-kept";

export type CleanupCode = typeof WORKTREE_KEPT_CODE;

/** An error carrying the cleanup retry code and HTTP status a refusal answers with. */
export class CleanupError extends Error {
  constructor(
    name: string,
    message: string,
    readonly status: number = 409,
    readonly code?: CleanupCode,
  ) {
    super(message);
    this.name = name;
  }
}

/** Whether a DELETE request asked to discard what git would keep. */
export function forceRequested(url: string): boolean {
  return new URL(url).searchParams.get("force") === "1";
}

/** True when a refusal names work a second confirmation can throw away. */
export function isForcedRetry(code: string | undefined): boolean {
  return code === WORKTREE_KEPT_CODE;
}

/** True when a failed delete carries such a refusal. */
export function isForcedRetryRefusal(error: unknown): boolean {
  return isForcedRetry((error as { code?: string } | null | undefined)?.code);
}

/** An error a delete dialog will offer to retry with `force`. */
export interface ForcedRetryError extends Error {
  code: CleanupCode;
}

/** Build one for a refusal the server reported in a response body. */
export function forcedRetryError(
  message: string,
  code: CleanupCode = WORKTREE_KEPT_CODE,
): ForcedRetryError {
  return Object.assign(new Error(message), { code });
}

/** The reason and retry code a stopped cleanup leaves on its row. */
export function cleanupFailure(err: unknown): { error: string; code?: CleanupCode } {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const message = err instanceof Error ? err.message : String(err);
  return code === WORKTREE_KEPT_CODE
    ? { error: message, code: WORKTREE_KEPT_CODE }
    : { error: message };
}

/**
 * The error a batch of refused chats reports: the first reason, and a retry the
 * dialog will offer when every failure is one a confirmation gets past.
 */
export function refusalError(
  failed: ReadonlyArray<{ error?: string | undefined; code?: string | undefined }>,
  fallback: string,
): Error {
  const reason = failed[0]?.error ?? fallback;
  return failed.length > 0 && failed.every((failure) => isForcedRetry(failure.code))
    ? forcedRetryError(reason)
    : new Error(reason);
}
