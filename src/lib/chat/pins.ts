import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { newId } from "@/lib/ids";

/** Per-viewer chat pins: each account pins chats in its own list. */

/** The pins of one viewer among the given chats. */
export async function pinnedSessionIds(
  viewerId: string,
  sessionIds: readonly string[],
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await prisma.chatSessionPin.findMany({
    where: { userId: viewerId, sessionId: { in: [...sessionIds] } },
    select: { sessionId: true },
  });
  return new Set(rows.map((row) => row.sessionId));
}

/** The pins of one viewer among the chats matching a query. */
export async function pinnedSessionIdsWhere(
  viewerId: string,
  sessionWhere: Prisma.ChatSessionWhereInput,
): Promise<string[]> {
  const rows = await prisma.chatSessionPin.findMany({
    where: { userId: viewerId, session: sessionWhere },
    select: { sessionId: true },
  });
  return rows.map((row) => row.sessionId);
}

/** Whether this viewer pinned the chat. */
export async function isSessionPinned(viewerId: string, sessionId: string): Promise<boolean> {
  const row = await prisma.chatSessionPin.findFirst({
    where: { userId: viewerId, sessionId },
    select: { id: true },
  });
  return row !== null;
}

/** Pin or unpin a chat in one viewer's list. */
export async function setSessionPinned(
  viewerId: string,
  sessionId: string,
  pinned: boolean,
): Promise<void> {
  if (pinned) {
    await prisma.chatSessionPin.upsert({
      where: { sessionId_userId: { sessionId, userId: viewerId } },
      create: { id: newId(), sessionId, userId: viewerId },
      update: {},
    });
    return;
  }
  await prisma.chatSessionPin.deleteMany({ where: { sessionId, userId: viewerId } });
}
