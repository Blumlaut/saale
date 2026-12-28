/**
 * Who sent each message, for a transcript shared between project members.
 *
 * Legacy user rows carry no `senderId` and belong to the project owner, while
 * a new message names the signed-in account that sent it.
 */

import { prisma } from "@/lib/db";
import { toChatParticipant } from "@/lib/cowork/access";
import { PARTICIPANT_SELECT } from "@/lib/cowork/participant-select";
import type { ChatParticipant } from "@/lib/cowork/types";

/** The account a message is attributed to, or null when its chat has no attendees. */
export function effectiveSenderId(
  message: { senderId?: string | null },
  ownerId: string,
  shared: boolean,
): string | null {
  if (typeof message.senderId === "string" && message.senderId.length > 0) return message.senderId;
  return shared ? ownerId : null;
}

/** The sender of each message, keyed by message id. */
export async function messageSenders(
  messages: ReadonlyArray<{ id: string; senderId?: string | null }>,
  options: { ownerId: string; shared: boolean },
): Promise<Map<string, ChatParticipant>> {
  const result = new Map<string, ChatParticipant>();
  const attributed = new Map<string, string>();
  for (const message of messages) {
    const senderId = effectiveSenderId(message, options.ownerId, options.shared);
    if (senderId) attributed.set(message.id, senderId);
  }
  if (attributed.size === 0) return result;

  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(attributed.values())] } },
    select: PARTICIPANT_SELECT,
  });
  const byId = new Map(users.map((user) => [user.id, toChatParticipant(user)]));
  for (const [messageId, senderId] of attributed) {
    const sender = byId.get(senderId);
    if (sender) result.set(messageId, sender);
  }
  return result;
}

/** One account as a chat participant, for a message just written. */
export async function chatParticipantById(userId: string): Promise<ChatParticipant | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: PARTICIPANT_SELECT });
  return user ? toChatParticipant(user) : null;
}
