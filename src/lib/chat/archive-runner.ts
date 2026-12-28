/**
 * The chat archives nobody waits for.
 *
 * A coder chat's archive is a git worktree, a branch, whatever it left running
 * and its transcript directory. None of that belongs between the click and the
 * answer, so an archive request marks the chat and this module puts it away.
 * The mark is what the lists show as a greyed row, and it clears when the
 * archive is done or stops. A stopped archive leaves its reason on the row, so
 * the lists can show what happened instead of a chat that quietly stayed.
 *
 * The queue is the database rather than memory: an archive interrupted by a
 * restart is picked up on the next pass instead of leaving a chat marked
 * forever.
 */

import { prisma } from "@/lib/db";
import { refuseChatWorktreeDelete } from "@/lib/coder/worktree-removal";
import { cleanupFailure, type CleanupCode } from "@/lib/coder/force-delete";
import { startCleanupBudget } from "@/lib/coder/cleanup-budget";
import { archiveChat } from "./archive";

/** How often a pass looks for what a restart left marked. */
const SWEEP_INTERVAL_MS = 30_000;

/** A chat an archive request has marked, and the answer the user already gave. */
interface QueuedArchive {
  id: string;
  userId: string;
  archivingForce: boolean;
  archivingAt: Date;
}

/** What a batch archive did: the chats marked for it, and the ones it could not start. */
export interface QueuedArchives {
  queued: string[];
  failed: Array<{ sessionId: string; error: string; code?: CleanupCode }>;
}

/**
 * Mark one chat for archiving and start the runner.
 *
 * A checkout holding work that exists nowhere else refuses here, while the user
 * still has the box that can confirm the discard.
 *
 * @throws when the chat does not exist or is not owned by the user.
 */
async function queueChatArchive(
  userId: string,
  sessionId: string,
  force: boolean = false,
): Promise<void> {
  const session = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: { projectId: true, archivedAt: true, archivingAt: true },
  });
  if (!session) throw new Error(`Chat not found: ${sessionId}`);
  if (session.archivedAt || session.archivingAt) return;

  if (session.projectId && !force) {
    await refuseChatWorktreeDelete(userId, sessionId, startCleanupBudget());
  }

  await prisma.chatSession.updateMany({
    where: { id: sessionId, userId },
    data: {
      archivingAt: new Date(),
      archivingForce: force,
      // A new attempt answers the last one's error.
      archiveError: null,
      archiveErrorCode: null,
    },
  });

  void runArchives();
}

/**
 * Mark several chats for archiving in one pass.
 *
 * A chat that cannot be marked (an id from another account, a checkout that
 * refuses) must not abort the batch. The caller gets back what is on its way
 * into the archive and what is not, so it can keep the failures for a retry.
 */
export async function queueChatArchives(
  userId: string,
  sessionIds: string[],
  force: boolean = false,
): Promise<QueuedArchives> {
  const queued: string[] = [];
  const failed: QueuedArchives["failed"] = [];

  // A repeated id would report a "not found" failure on its second pass.
  for (const sessionId of new Set(sessionIds)) {
    try {
      await queueChatArchive(userId, sessionId, force);
      queued.push(sessionId);
    } catch (err) {
      console.error(`Failed to queue the archive of chat session ${sessionId}:`, err);
      const failure = cleanupFailure(err);
      // The refused chat wears the reason, so it is never a chat that quietly
      // stayed. The where clause leaves a newer queue entry alone.
      await prisma.chatSession
        .updateMany({
          where: { id: sessionId, userId, archivingAt: null, archivedAt: null },
          data: { archiveError: failure.error, archiveErrorCode: failure.code ?? null },
        })
        .catch((markErr: unknown) => {
          console.error(`Failed to record the archive failure of chat ${sessionId}:`, markErr);
        });
      failed.push({
        sessionId,
        error: failure.error,
        ...(failure.code ? { code: failure.code } : {}),
      });
    }
  }

  return { queued, failed };
}

/** The pass in flight, so two callers share one walk through the queue. */
let running: Promise<void> | null = null;

/** Archive the chats an archive request has marked. */
export async function runArchives(): Promise<void> {
  running ??= drain().finally(() => {
    running = null;
  });
  return running;
}

/**
 * Look for marked chats that nothing is working on.
 *
 * Every archive request starts the runner, so this is for the one case with no
 * request behind it: an archive the previous process did not finish. Called by
 * the server's boot hook (`src/instrumentation.ts`).
 */
export function startArchiveSweep(): void {
  const timer = setInterval(() => void runArchives(), SWEEP_INTERVAL_MS);
  // A sweep is never a reason for the process to stay up.
  timer.unref();
}

/** Work through the marked chats one at a time: each may be a git removal. */
async function drain(): Promise<void> {
  try {
    for (;;) {
      const next = await prisma.chatSession.findFirst({
        where: { archivingAt: { not: null } },
        orderBy: { archivingAt: "asc" },
        select: { id: true, userId: true, archivingForce: true, archivingAt: true },
      });
      if (!next) return;
      const { archivingAt } = next;
      if (!archivingAt) return;
      // A row nothing could clear would come back from this query forever.
      if (
        !(await archive({
          id: next.id,
          userId: next.userId,
          archivingForce: next.archivingForce,
          archivingAt,
        }))
      )
        return;
    }
  } catch (err) {
    console.error("Failed to work through the queued chat archives:", err);
  }
}

/**
 * Archive one marked chat, and unmark it when the archive stops for a reason.
 *
 * Answers false when the chat is still marked, which is the pass's cue to stop
 * instead of asking for the same row again.
 */
async function archive(next: QueuedArchive): Promise<boolean> {
  try {
    if (await archiveChat(next.userId, next.id, next.archivingForce, { claim: next.archivingAt })) {
      return true;
    }
    // The claim no longer holds, so this pass did not land the archive. Drop
    // the stale mark and move on, instead of asking for the same row forever.
    return clearClaim(next);
  } catch (err) {
    console.error(`Failed to archive chat session ${next.id}:`, err);
    return clearClaim(next, err);
  }
}

/**
 * Drop a queued mark only while it is still the claim this pass read.
 *
 * A failure carries the reason onto the row, so the chat that stayed wears it
 * instead of coming back looking as though nothing happened.
 */
async function clearClaim(next: QueuedArchive, failure?: unknown): Promise<boolean> {
  try {
    const record = failure === undefined ? null : cleanupFailure(failure);
    // A newer queue entry for the same chat keeps its mark.
    await prisma.chatSession.updateMany({
      where: { id: next.id, userId: next.userId, archivingAt: next.archivingAt },
      data: {
        archivingAt: null,
        archivingForce: false,
        ...(record ? { archiveError: record.error, archiveErrorCode: record.code ?? null } : {}),
      },
    });
    return true;
  } catch (clearErr) {
    console.error(`Failed to unmark chat session ${next.id}:`, clearErr);
    return false;
  }
}
