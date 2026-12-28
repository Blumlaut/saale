/**
 * Putting a chat away, and bringing it back.
 *
 * An archived chat leaves every list and stays readable and searchable. A
 * project chat takes its checkout with it, so a checkout holding work that
 * exists nowhere else refuses and the chat stays where it was. That also means
 * a project chat never comes back: there is nothing left for it to run in.
 *
 * The rows are marked only once the checkout is gone. A queued archive keeps
 * its `archivingAt` mark for the lists to grey the row, and an unarchive clears
 * it so a chat still in the queue stays in the list. An archive that stops
 * leaves `archiveError` and its code on the row, and the next attempt clears
 * them.
 */

import { prisma } from "@/lib/db";
import { resolveChatAccess } from "@/lib/cowork/access";
import { releaseChatCheckout } from "@/lib/coder/worktree-removal";
import { cleanupFailure, type CleanupCode } from "@/lib/coder/force-delete";
import { startCleanupBudget } from "@/lib/coder/cleanup-budget";

/** A chat that cannot be moved to or out of the archive. */
export class ArchiveError extends Error {
  constructor(
    message: string,
    readonly status: number = 409,
    readonly code?: CleanupCode,
  ) {
    super(message);
    this.name = "ArchiveError";
  }
}

/** What one archive request did, per chat. */
export interface ArchivedChats {
  archived: string[];
  failed: Array<{ sessionId: string; error: string; code?: CleanupCode }>;
}

/** Whether a chat can come back out of the archive. */
export function canUnarchive(chat: { projectId: string | null }): boolean {
  return chat.projectId === null;
}

/**
 * Throw when a chat cannot take a new run: an archived or archiving project
 * chat lost its checkout, so there is nowhere for it to run.
 */
export async function refuseArchivedRun(userId: string, sessionId: string): Promise<void> {
  const chat = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: { projectId: true, archivedAt: true, archivingAt: true },
  });
  if ((chat?.archivedAt || chat?.archivingAt) && chat.projectId) {
    throw new ArchiveError(
      "This chat is archived and its checkout is gone, so it cannot answer. Start a new chat in the project.",
    );
  }
}

/** What one archive call was asked to guarantee before it moves a chat. */
export interface ArchiveChatOptions {
  /** The `archivingAt` mark a queued runner read; the archive lands only while it holds. */
  claim?: Date;
  /** Only archive when the chat has stayed quiet since this instant. */
  idleBefore?: Date;
}

/**
 * Archive one chat: take its checkout away, then mark it and the chats it
 * started as archived.
 *
 * A chat the runner was handed carries an `archivingAt` mark (`claim`), and the
 * row is marked only while that mark is still there, so an archive cancelled
 * before this point does not land afterwards. The idle sweep claims its own row
 * only while `lastActivityAt` is still before the cutoff, so a chat the user
 * resumed during the sweep stays live.
 *
 * @throws {ArchiveError} when the chat is not the user's, or its checkout holds
 *   work a plain archive would lose.
 */
export async function archiveChat(
  userId: string,
  sessionId: string,
  force: boolean = false,
  options: ArchiveChatOptions = {},
): Promise<boolean> {
  const { claim, idleBefore } = options;
  const budget = startCleanupBudget();
  const session = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: {
      title: true,
      projectId: true,
      archivedAt: true,
      archivingAt: true,
      lastActivityAt: true,
      deletingAt: true,
    },
  });
  if (!session) throw new ArchiveError("Chat not found", 404);
  if (session.archivedAt || session.deletingAt) return false;
  // An unarchive cleared the mark while this pass was on its way to the row.
  if (claim && session.archivingAt?.getTime() !== claim.getTime()) return false;
  if (idleBefore && session.lastActivityAt.getTime() >= idleBefore.getTime()) return false;
  if (idleBefore && !claim && session.archivingAt) return false;

  let held = claim ?? session.archivingAt ?? null;
  if (!held && idleBefore) {
    const stamp = new Date();
    const claimed = await prisma.chatSession.updateMany({
      where: {
        id: sessionId,
        userId,
        archivedAt: null,
        archivingAt: null,
        deletingAt: null,
        lastActivityAt: { lt: idleBefore },
      },
      data: { archivingAt: stamp, archivingForce: force },
    });
    if (claimed.count === 0) return false;
    held = stamp;
  }

  try {
    // Same rule as a delete: a checkout holding work nobody else has refuses
    // until the user says the work can go.
    if (session.projectId) await releaseChatCheckout(userId, sessionId, force, budget);

    // The children work in this chat's checkout, so they go away with it.
    const archivedAt = new Date();
    let moved = false;
    await prisma.$transaction(async (tx) => {
      const updated = await tx.chatSession.updateMany({
        where: {
          id: sessionId,
          userId,
          ...(held ? { archivingAt: held } : {}),
        },
        data: {
          archivedAt,
          archivingAt: null,
          archivingForce: false,
          archiveError: null,
          archiveErrorCode: null,
        },
      });
      if (updated.count === 0) return;
      moved = true;
      await tx.chatSession.updateMany({
        where: { parentSessionId: sessionId, userId, archivedAt: null },
        data: { archivedAt },
      });
    });
    return moved;
  } catch (err) {
    if (held) {
      // The queued archive leaves why it stopped on the row, so the lists can
      // say so. The idle sweep stays quiet: nobody asked for its archives.
      const failure = claim ? cleanupFailure(err) : null;
      await prisma.chatSession
        .updateMany({
          where: { id: sessionId, userId, archivingAt: held },
          data: {
            archivingAt: null,
            archivingForce: false,
            ...(failure
              ? { archiveError: failure.error, archiveErrorCode: failure.code ?? null }
              : {}),
          },
        })
        .catch((clearErr: unknown) => {
          console.error(`Failed to clear the archive mark of chat ${sessionId}:`, clearErr);
        });
    }
    throw err;
  }
}

/**
 * Put a chat back in the lists, or take a queued archive back out of the
 * runner's queue.
 *
 * @throws {ArchiveError} for a project chat: its checkout was removed when it was
 *   archived, and a chat with nowhere to run is not one to open again.
 */
export async function unarchiveChat(userId: string, sessionId: string): Promise<void> {
  const session = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: { projectId: true, archivedAt: true, archivingAt: true, deletingAt: true },
  });
  if (!session) throw new ArchiveError("Chat not found", 404);
  if (!canUnarchive(session)) {
    throw new ArchiveError("A project chat cannot be unarchived: its checkout is gone");
  }
  if (!session.archivedAt && !session.archivingAt) return;

  const moved = await prisma.$transaction(async (tx) => {
    const updated = await tx.chatSession.updateMany({
      where: { id: sessionId, userId, deletingAt: null },
      data: { archivedAt: null, archivingAt: null, archivingForce: false },
    });
    if (updated.count === 0) return false;
    await tx.chatSession.updateMany({
      where: { parentSessionId: sessionId, userId },
      data: { archivedAt: null },
    });
    return true;
  });
  if (!moved) throw new ArchiveError("This chat is being deleted");
}

/**
 * Unarchive several chats in one request.
 *
 * One chat's refusal must not stop the rest, so the answer names what moved and
 * what did not, and the caller retries only the failures.
 */
export async function unarchiveChats(
  viewerId: string,
  ids: readonly string[],
): Promise<ArchivedChats> {
  const done: string[] = [];
  const failed: ArchivedChats["failed"] = [];

  for (const sessionId of ids) {
    try {
      const access = await resolveChatAccess(viewerId, sessionId);
      if (!access) throw new ArchiveError("Chat not found", 404);
      if (!access.canManage) {
        throw new ArchiveError("Only the chat's owner or creator can manage this chat", 403);
      }
      await unarchiveChat(access.ownerId, sessionId);
      done.push(sessionId);
    } catch (err) {
      const refusal = err instanceof ArchiveError ? err : null;
      if (!refusal) console.error(`Failed to unarchive chat ${sessionId}:`, err);
      failed.push({
        sessionId,
        error: refusal?.message ?? "Could not unarchive the chat",
        ...(refusal?.code ? { code: refusal.code } : {}),
      });
    }
  }

  return { archived: done, failed };
}

/**
 * The chats the archive sweep may take, of one account: idle, not pinned, not
 * on their way out, and not a child (a child goes with its parent).
 */
export function idleChatWhere(userId: string, cutoff: Date) {
  return {
    userId,
    parentSessionId: null,
    archivedAt: null,
    archivingAt: null,
    pinned: false,
    deletingAt: null,
    lastActivityAt: { lt: cutoff },
  } as const;
}
