/**
 * Removing a coder chat's worktree.
 *
 * This is where a deleted chat's checkout goes, and it decides the whole
 * question: what exists only here. Commits that no other ref carries, changes
 * that were never committed and a checkout whose repo is gone are all refused
 * as `WORKTREE_KEPT_CODE`, so the user can decide to discard them and retry
 * with `force`. A branch that is safe to drop goes with its checkout, so a
 * project does not fill up with branches nothing points at any more.
 *
 * The refusal is decided before anything is removed, so the delete box can ask
 * while the chat is still whole, and a delete the user asked for in the
 * background stops before it touches a thing.
 *
 * A confirmed delete never gets stuck: git's own removal is tried with both
 * force flags, and the directory is deleted outright when git still refuses.
 * The row goes last, so a failure leaves something to retry, and it carries the
 * removal's lease from before the first file is deleted to the end, so one
 * removal runs at a time and a removal cut short by a restart is finished by
 * the next attempt.
 */

import { prisma } from "@/lib/db";
import { get as getPooledEntry, getPoolKey, remove as removePooled } from "@/lib/pi/agent-pool";
import { CleanupError, WORKTREE_KEPT_CODE, type CleanupCode } from "./force-delete";
import {
  deleteBranch,
  deleteWorktreeDirectory,
  GitError,
  isBranchPushed,
  readCheckoutBranch,
  readCheckoutDirt,
  removeWorktree,
} from "./git";
import { loadChatCheckout } from "./checkout";
import { withRepoLock } from "./lock";
import { resolveCoderPath, workspaceDirectoryExists } from "./paths";
import { stopChatProcesses } from "./processes";
import type { CleanupBudget } from "./cleanup-budget";
import { WORKTREE_ACTIVE, WORKTREE_REMOVED, WORKTREE_REMOVING } from "./worktree-status";

/**
 * Paths the toolchain rewrites on its own, so changes to them are tool output:
 * the agent's `.tmp` scratch and the file Next.js regenerates on every run.
 */
const REGENERATED_PATHS: readonly string[] = [".tmp", "next-env.d.ts"];

/** How many changed paths a refusal names before it says "and N more". */
const MAX_LISTED_PATHS = 5;

/** How long a removal's claim on the row stands without a heartbeat from the pass holding it. */
const REMOVAL_LEASE_MS = 30_000;

/** How often the pass that is deleting renews its claim. */
const REMOVAL_HEARTBEAT_MS = 10_000;

/** How often a pass waiting on another one's removal looks again. */
const REMOVAL_POLL_MS = 2_000;

/** How long a pass waits for a removal another pass holds. */
const REMOVAL_WAIT_MS = 15 * 60_000;

/** Wait, without holding the event loop open. */
function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** What is left of an archive's budget, as an extra argument when there is one. */
function timeoutArg(budget: CleanupBudget | undefined): [number?] {
  return budget ? [budget.secondsLeft()] : [];
}

/** The changed paths a refusal names, capped so the message stays readable. */
function dirtyPathList(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_LISTED_PATHS);
  const rest = paths.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}

/** A removal git refused, with the reason it gave. */
export class CoderCleanupError extends CleanupError {
  constructor(message: string, status = 409, code?: CleanupCode) {
    super("CoderCleanupError", message, status, code);
  }
}

/** A checkout holding work a confirmed delete was not asked to keep. */
function keptWork(message: string): CoderCleanupError {
  return new CoderCleanupError(message, 409, WORKTREE_KEPT_CODE);
}

/** What removing a chat's worktree did. */
export interface RemovedWorktree {
  /** The workspace-relative path, or null when the chat had no worktree. */
  path: string | null;
  removed: boolean;
}

/** A chat's checkout as a delete sees it, before anything is removed. */
interface ChatCheckout {
  sessionId: string;
  /** The project whose repo checkout belongs to. */
  projectId: string;
  /** The workspace-relative path of the checkout. */
  path: string;
  /** The branch the chat opened on. */
  branch: string;
  repoPath: string | null;
  repoExists: boolean;
  checkoutExists: boolean;
  /** The branch the checkout is on now, "" when git could not be asked. */
  currentBranch: string;
  /** Whether git could read the checkout at all. */
  readable: boolean;
  /** A removal already started on this checkout, so it is finished, not judged. */
  removalStarted: boolean;
}

/**
 * The checkout a chat would lose, or null when it has none to lose.
 *
 * `null` covers a normal chat, a coder chat that never built a worktree, and
 * one whose checkout was already removed.
 */
async function readChatCheckout(
  userId: string,
  sessionId: string,
  budget?: CleanupBudget,
): Promise<ChatCheckout | null> {
  const chat = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: { projectId: true },
  });
  if (!chat || !chat.projectId) return null;

  const project = await prisma.coderProject.findFirst({
    where: { id: chat.projectId, userId },
    select: { repoPath: true },
  });
  const worktree = await prisma.coderWorktree.findUnique({ where: { sessionId } });
  if (!worktree) return null;
  // A removal cut short is finished, not refused: what git reports missing from
  // this checkout is what that removal deleted.
  const removalStarted = worktree.status === WORKTREE_REMOVING;
  if (worktree.status !== WORKTREE_ACTIVE && !removalStarted) return null;

  const repoPath = project?.repoPath ?? null;
  const repoExists = repoPath !== null && (await workspaceDirectoryExists(userId, repoPath));
  const checkoutExists = await workspaceDirectoryExists(userId, worktree.path);
  // One cheap question here. Whether the files are dirty walks the whole tree,
  // which only the refusal needs, so it waits until then.
  const probe =
    checkoutExists && !removalStarted
      ? await readCheckoutBranch(userId, worktree.path, ...timeoutArg(budget)).catch(
          (err: unknown) => {
            console.error(`Failed to read the checkout ${worktree.path}:`, err);
            // A step that ran out of time is the archive timing out, never a refusal.
            budget?.secondsLeft();
            return null;
          },
        )
      : null;

  return {
    sessionId,
    projectId: chat.projectId,
    path: worktree.path,
    branch: worktree.branch,
    repoPath,
    repoExists,
    checkoutExists,
    currentBranch: probe?.branch ?? "",
    readable: probe?.readable ?? false,
    removalStarted,
  };
}

/**
 * Take a chat's checkout away, as a delete or an archive would.
 *
 * A chat in the project's own checkout has no worktree to remove and shares
 * that checkout with its siblings, so only the commands carrying its id can go.
 *
 * @throws {CoderCleanupError} when the checkout holds work that exists nowhere else.
 */
export async function releaseChatCheckout(
  userId: string,
  sessionId: string,
  force: boolean = false,
  budget?: CleanupBudget,
): Promise<void> {
  const worktree = await removeChatWorktree(userId, sessionId, force, budget);
  if (worktree.removed) return;
  if (await loadChatCheckout(userId, sessionId)) {
    await stopChatProcesses(
      userId,
      sessionId,
      budget ? { timeoutSeconds: budget.secondsLeft() } : {},
    );
  }
}

/** What the row says about a removal another pass may be holding. */
interface RemovalRow {
  status: string;
  removingAt: Date | null;
}

async function readRemovalRow(sessionId: string): Promise<RemovalRow | null> {
  return prisma.coderWorktree.findUnique({
    where: { sessionId },
    select: { status: true, removingAt: true },
  });
}

/** Whether someone is still deleting this checkout. */
function claimIsHeld(row: RemovalRow): boolean {
  if (row.status !== WORKTREE_REMOVING || row.removingAt === null) return false;
  return Date.now() - row.removingAt.getTime() < REMOVAL_LEASE_MS;
}

/**
 * Take the checkout for removal, or answer false when another pass holds it.
 *
 * `removingAt` is the lease: the pass that holds it renews it while it deletes,
 * and a removal whose pass died is taken over once the lease runs out. A row
 * marked as removing with no lease at all is one from before the lease existed.
 */
async function claimRemoval(sessionId: string): Promise<boolean> {
  const now = new Date();
  const stale = new Date(now.getTime() - REMOVAL_LEASE_MS);
  const claimed = await prisma.coderWorktree.updateMany({
    where: {
      sessionId,
      OR: [
        { status: WORKTREE_ACTIVE },
        { status: WORKTREE_REMOVING, removingAt: null },
        { status: WORKTREE_REMOVING, removingAt: { lt: stale } },
      ],
    },
    data: { status: WORKTREE_REMOVING, removingAt: now },
  });
  return claimed.count > 0;
}

/** Say the removal is still being worked on, so no other pass takes it over. */
function holdRemoval(sessionId: string): () => void {
  const timer = setInterval(() => {
    void prisma.coderWorktree
      .updateMany({
        where: { sessionId, status: WORKTREE_REMOVING },
        data: { removingAt: new Date() },
      })
      .catch((err: unknown) => {
        console.error(`Failed to renew the removal claim of chat ${sessionId}:`, err);
      });
  }, REMOVAL_HEARTBEAT_MS);
  // A removal is never a reason for the process to stay up.
  timer.unref();
  return () => clearInterval(timer);
}

/** Wait for the pass holding this checkout's removal to finish or go stale. */
async function waitForRemoval(
  sessionId: string,
  budget?: CleanupBudget,
): Promise<"removed" | "claimable"> {
  const deadline = Date.now() + REMOVAL_WAIT_MS;
  for (;;) {
    const row = await readRemovalRow(sessionId);
    if (!row || row.status === WORKTREE_REMOVED) return "removed";
    if (!claimIsHeld(row)) return "claimable";
    if (Date.now() >= deadline) {
      throw new CoderCleanupError(
        "Another removal of this checkout is still running. Try again once it has finished.",
        409,
      );
    }
    budget?.secondsLeft();
    await delay(REMOVAL_POLL_MS);
  }
}

/**
 * Why a plain delete keeps this checkout, if it does.
 *
 * Both branches are asked: the one the chat opened on, and the one the checkout
 * is on now. A run that reviewed a pull request by checking its branch out left
 * it there, and that is where the work is. A branch git cannot see has nothing
 * to lose, so it never blocks a delete.
 */
async function keptWorkReason(
  userId: string,
  checkout: ChatCheckout,
  budget?: CleanupBudget,
): Promise<string | null> {
  const reason = await refusalReason(userId, checkout, budget);
  if (!reason) return null;
  // A removal that took the checkout over while these checks ran is what
  // emptied it, so what they read is that removal's doing, not work to keep.
  const row = await readRemovalRow(checkout.sessionId);
  return row?.status === WORKTREE_ACTIVE ? reason : null;
}

/** The refusal the checkout itself answers, before the row is asked again. */
async function refusalReason(
  userId: string,
  checkout: ChatCheckout,
  budget?: CleanupBudget,
): Promise<string | null> {
  // The removal that left this checkout half gone was already cleared to go.
  if (checkout.removalStarted) return null;

  const repoPath = checkout.repoPath;
  if (checkout.repoExists && repoPath !== null) {
    const branches = [...new Set([checkout.branch, checkout.currentBranch])].filter(Boolean);
    const pushed = await Promise.all(
      branches.map((branch) =>
        isBranchPushed(userId, repoPath, branch, ...timeoutArg(budget)).catch((err: unknown) => {
          console.error(`Failed to read the branch ${branch} of ${repoPath}:`, err);
          budget?.secondsLeft();
          return false;
        }),
      ),
    );
    const loose = branches[pushed.indexOf(false)];
    if (loose) {
      return `The branch ${loose} has commits that exist nowhere else. Push them, or delete the checkout anyway.`;
    }
  }

  if (checkout.checkoutExists && (!checkout.repoExists || repoPath === null)) {
    return `The repo for ${checkout.path} is gone, so its files may be the only copy. Delete them by hand if you are sure.`;
  }

  if (!checkout.checkoutExists) return null;

  // A directory git does not know is a checkout whose registration went (a
  // pruned worktree, a re-cloned repo). What is in it is all that is left.
  if (!checkout.readable) return notAWorktree(checkout);

  const dirt = await readCheckoutDirt(
    userId,
    checkout.path,
    REGENERATED_PATHS,
    ...timeoutArg(budget),
  ).catch((err: unknown) => {
    console.error(`Failed to read the checkout ${checkout.path}:`, err);
    budget?.secondsLeft();
    return null;
  });
  if (dirt === null) return notAWorktree(checkout);

  if (!dirt.clean) {
    return `The checkout ${checkout.path} has changes that were never committed: ${dirtyPathList(dirt.paths)}. Commit them, or delete the checkout anyway.`;
  }

  return null;
}

/** The refusal for a directory whose files are the only copy. */
function notAWorktree(checkout: ChatCheckout): string {
  return `The checkout ${checkout.path} is not a git worktree any more, so its files may be the only copy. Delete the checkout anyway.`;
}

/**
 * Throw what a plain delete of this chat's checkout would stop for.
 *
 * Nothing is removed, so a delete that asks the question first leaves the work
 * exactly where it was until the answer comes back.
 */
export async function refuseChatWorktreeDelete(
  userId: string,
  sessionId: string,
  budget?: CleanupBudget,
): Promise<void> {
  const checkout = await readChatCheckout(userId, sessionId, budget);
  if (!checkout) return;

  const reason = await keptWorkReason(userId, checkout, budget);
  if (reason) throw keptWork(reason);
}

/**
 * Remove a coder chat's worktree and its branch, then forget the row.
 *
 * A checkout holding work that exists nowhere else is refused with a message
 * the user can act on, and nothing is deleted: the chat stays, and so does the
 * work in it.
 */
export async function removeChatWorktree(
  userId: string,
  sessionId: string,
  force: boolean = false,
  budget?: CleanupBudget,
): Promise<RemovedWorktree> {
  const checkout = await readChatCheckout(userId, sessionId, budget);
  if (!checkout) return { path: null, removed: false };

  // The same per-repo lock worktree creation and the panel's git actions hold,
  // so a delete cannot prune a worktree another command is just adding.
  return withRepoLock(checkout.projectId, async () => {
    const { path, branch, repoPath, repoExists, checkoutExists } = checkout;

    // Another pass may have started or finished this removal while this one
    // waited its turn, and the checkout this pass read is then already stale.
    const row = await readRemovalRow(sessionId);
    if (!row || row.status === WORKTREE_REMOVED) return { path, removed: true };
    let resuming = checkout.removalStarted || row.status === WORKTREE_REMOVING;

    if (!force && !resuming) {
      const reason = await keptWorkReason(userId, checkout, budget);
      if (reason) throw keptWork(reason);
    }

    // One removal at a time, whatever runs it: the claim on the row is held by
    // whoever is deleting and renewed while it works, so a removal that takes
    // minutes still has no second pass beside it.
    while (!(await claimRemoval(sessionId))) {
      if ((await waitForRemoval(sessionId, budget)) === "removed") {
        return { path, removed: true };
      }
      resuming = true;
    }

    // A resumed removal has to get past git's own dirty check: the files it
    // reports missing are the ones the earlier attempt deleted.
    const discard = force || resuming;
    const release = holdRemoval(sessionId);
    try {
      // Everything the chat left running goes first, whether or not the
      // directory is still there: a dev server started before it went keeps
      // its deleted cwd.
      await stopChatProcesses(userId, sessionId, {
        ownCheckout: resolveCoderPath(userId, path),
        ...(budget ? { timeoutSeconds: budget.secondsLeft() } : {}),
      });

      if (checkoutExists) {
        if (repoPath === null || !repoExists) {
          // Nothing left to compare the checkout against, so what is in it is
          // all that is left of the work done there.
          await deleteWorktreeDirectory(userId, path, ...timeoutArg(budget));
        } else {
          try {
            await removeWorktree(userId, {
              repoDir: repoPath,
              dir: path,
              force: discard,
              ...(budget ? { timeoutSeconds: budget.secondsLeft() } : {}),
            });
          } catch (err) {
            if (err instanceof GitError && !discard) {
              console.error(`git refused to remove ${path} for ${sessionId}:`, err);
              // Out of time is the archive timing out, not a checkout to discard.
              budget?.secondsLeft();
              throw keptWork(err.message);
            }
            throw err;
          }
        }
      }

      await prisma.coderWorktree.update({
        where: { sessionId },
        data: { status: WORKTREE_REMOVED, removedAt: new Date(), removingAt: null },
      });

      if (repoExists && repoPath !== null) {
        await deleteBranch(userId, {
          repoDir: repoPath,
          branch,
          ...(budget ? { timeoutSeconds: budget.secondsLeft() } : {}),
        }).catch((err: unknown) => {
          // The chat is gone either way; a branch left behind is git's to explain.
          console.error(`Failed to delete the branch ${branch} of ${sessionId}:`, err);
        });
      }

      const poolKey = getPoolKey(userId, sessionId);
      if (getPooledEntry(poolKey)) await removePooled(poolKey);

      return { path, removed: true };
    } finally {
      release();
    }
  });
}
