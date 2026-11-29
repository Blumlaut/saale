import { prisma } from "@/lib/db";
import { fetchMessageBody } from "./imap";

/** The ids a reply carries so the recipient's client keeps one thread. */
export interface ReplyHeaders {
  inReplyTo: string;
  references: string;
}

/**
 * The headers a reply to one of the user's messages has to carry.
 *
 * The ids live in the message headers, which are read when the body is fetched,
 * so a message the user has never opened is fetched here first. Returns null for
 * a message that is not the user's, or one that carries no Message-ID at all.
 */
export async function replyHeadersFor(params: {
  userId: string;
  messageId: string;
}): Promise<ReplyHeaders | null> {
  const message = await prisma.emailMessage.findFirst({
    where: { id: params.messageId, account: { userId: params.userId } },
    select: { id: true, messageId: true, references: true },
  });
  if (!message) return null;

  let { messageId, references } = message;
  if (!messageId) {
    const fetched = await fetchMessageBody(message.id);
    messageId = fetched?.messageId ?? null;
    references = fetched?.references ?? references;
  }
  if (!messageId) return null;

  const chain = [references?.trim(), messageId].filter(Boolean).join(" ");
  return { inReplyTo: messageId, references: chain };
}
