import { prisma } from "@/lib/db";

/**
 * Mark a chat read: the user has it on screen, so anything said before now is
 * seen. The lists compare lastActivityAt against lastSeenAt for their dot.
 *
 * The owner check is in the where clause: a guessed session id updates nothing.
 */
export async function markChatRead(userId: string, sessionId: string): Promise<void> {
  await prisma.chatSession.updateMany({
    where: { id: sessionId, userId },
    data: { lastSeenAt: new Date() },
  });
}
