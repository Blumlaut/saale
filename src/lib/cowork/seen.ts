/**
 * Per-viewer read state for shared chats.
 *
 * A shared chat is read by several accounts, so `unread` compares each viewer's
 * own `ChatSessionSeen` row against `lastActivityAt`. The owner falls back to
 * the `ChatSession.lastSeenAt` column for chats nobody has marked per-viewer
 * yet, which keeps every pre-sharing chat read.
 */

import { prisma } from "@/lib/db";

interface SeenSession {
  id: string;
  userId: string;
  lastActivityAt: Date;
  lastSeenAt: Date | null;
}

/** The ids of the sessions this viewer has not seen the latest activity of. */
export async function unreadSessionIds(
  viewerId: string,
  sessions: ReadonlyArray<SeenSession>,
): Promise<Set<string>> {
  const unread = new Set<string>();
  if (sessions.length === 0) return unread;

  const rows = await prisma.chatSessionSeen.findMany({
    where: { userId: viewerId, sessionId: { in: sessions.map((session) => session.id) } },
    select: { sessionId: true, lastSeenAt: true },
  });
  const seenBySession = new Map(rows.map((row) => [row.sessionId, row.lastSeenAt]));

  for (const session of sessions) {
    const seen =
      seenBySession.get(session.id) ?? (session.userId === viewerId ? session.lastSeenAt : null);
    if (seen === null || session.lastActivityAt > seen) unread.add(session.id);
  }
  return unread;
}

/** Record that this viewer has the chat on screen right now. */
export async function markSessionSeen(
  viewerId: string,
  session: { id: string; userId: string },
): Promise<void> {
  const seenAt = new Date();
  await prisma.chatSessionSeen.upsert({
    where: { sessionId_userId: { sessionId: session.id, userId: viewerId } },
    create: { sessionId: session.id, userId: viewerId, lastSeenAt: seenAt },
    update: { lastSeenAt: seenAt },
  });
  // The owner's column is what a normal chat's unread dot reads.
  if (viewerId === session.userId) {
    await prisma.chatSession.updateMany({
      where: { id: session.id, userId: viewerId },
      data: { lastSeenAt: seenAt },
    });
  }
}
