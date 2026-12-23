import type { ChatMessage, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { newId } from "@/lib/ids";

/**
 * Add a message to a chat and move the chat's metadata with it.
 *
 * Every server path that writes a turn does the same two steps in this order:
 * the row, then the session's activity and count. A path that also names the
 * chat (a title from the prompt, a queued flag, attachments) passes that along.
 */
export async function appendChatMessage(options: {
  sessionId: string;
  /** The chat's owner, when the caller knows it: the session update is scoped to them. */
  userId?: string;
  role: "user" | "system";
  content: string;
  /** Whatever else this path writes to the session with the message. */
  sessionData?: Prisma.ChatSessionUpdateInput | null;
}): Promise<ChatMessage> {
  const message = await prisma.chatMessage.create({
    data: {
      id: newId(),
      sessionId: options.sessionId,
      role: options.role,
      content: options.content,
    },
  });

  await prisma.chatSession.update({
    where: { id: options.sessionId, ...(options.userId ? { userId: options.userId } : {}) },
    data: {
      lastActivityAt: new Date(),
      messageCount: { increment: 1 },
      // A message makes the chat live again, so an archived one comes back to
      // the lists on its own. A project chat never gets this far: it has no
      // checkout left and its run is refused.
      archivedAt: null,
      ...options.sessionData,
    },
  });

  return message;
}
