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
 * it so a chat still in the queue stays in the list.
 */

import { prisma } from "@/lib/db";
import { releaseChatCheckout } from "@/lib/coder/worktree-removal";
import type { CleanupCode } from "@/lib/coder/force-delete";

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

/**
 * Archive one chat: take its checkout away, then mark it and the chats it
 * started as archived.
 *
 * A chat the runner was handed carries an `archivingAt` mark (`claim`), and the
 * row is marked only while that mark is still there, so an archive cancelled
 * before this point does not land afterwards.
 *
 * @throws {ArchiveError} when the chat is not the user's, or its checkout holds
 *   work a plain archive would lose.
 */
export async function archiveChat(
  userId: string,
  sessionId: string,
  force: boolean = false,
  claim?: Date,
): Promise<void> {
  const session = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: { title: true, projectId: true, archivedAt: true, archivingAt: true },
  });
  if (!session) throw new ArchiveError("Chat not found", 404);
  if (session.archivedAt) return;
  // An unarchive cleared the mark while this pass was on its way to the row.
  if (claim && session.archivingAt?.getTime() !== claim.getTime()) return;

  // Same rule as a delete: a checkout holding work nobody else has refuses
  // until the user says the work can go.
  if (session.projectId) await releaseChatCheckout(userId, sessionId, force);

  // The children work in this chat's checkout, so they go away with it.
  const archivedAt = new Date();
  const held = claim ?? session.archivingAt;
  await prisma.$transaction(async (tx) => {
    const moved = await tx.chatSession.updateMany({
      where: {
        id: sessionId,
        userId,
        ...(held ? { archivingAt: held } : {}),
      },
      data: { archivedAt, archivingAt: null, archivingForce: false },
    });
    if (moved.count === 0) return;
    await tx.chatSession.updateMany({
      where: { parentSessionId: sessionId, userId, archivedAt: null },
      data: { archivedAt },
    });
  });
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
    select: { projectId: true, archivedAt: true, archivingAt: true },
  });
  if (!session) throw new ArchiveError("Chat not found", 404);
  if (!canUnarchive(session)) {
    throw new ArchiveError("A project chat cannot be unarchived: its checkout is gone");
  }
  if (!session.archivedAt && !session.archivingAt) return;

  await prisma.$transaction([
    prisma.chatSession.updateMany({
      where: { id: sessionId, userId },
      data: { archivedAt: null, archivingAt: null, archivingForce: false },
    }),
    prisma.chatSession.updateMany({
      where: { parentSessionId: sessionId, userId },
      data: { archivedAt: null },
    }),
  ]);
}

/**
 * Unarchive several chats in one request.
 *
 * One chat's refusal must not stop the rest, so the answer names what moved and
 * what did not, and the caller retries only the failures.
 */
export async function unarchiveChats(
  userId: string,
  ids: readonly string[],
): Promise<ArchivedChats> {
  const done: string[] = [];
  const failed: ArchivedChats["failed"] = [];

  for (const sessionId of ids) {
    try {
      await unarchiveChat(userId, sessionId);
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
