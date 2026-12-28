/**
 * Who took part in a chat, as the chat list draws them.
 *
 * Only accounts that posted a user message count, and the viewer is left out
 * so the row shows the teammates on the other side of the conversation. Legacy
 * user rows carry no sender, so they belong to the chat's owner.
 */

import { prisma } from "@/lib/db";
import { toChatParticipant } from "./access";
import type { ChatParticipant } from "./types";

/**
 * The posters of each chat, most recent first, without the viewer.
 *
 * Sessions nobody else posted in have no entry.
 */
export async function participantsBySession(
  sessions: ReadonlyArray<{ id: string; userId: string }>,
  viewerId: string,
): Promise<Map<string, ChatParticipant[]>> {
  const result = new Map<string, ChatParticipant[]>();
  if (sessions.length === 0) return result;

  const ownerBySession = new Map(sessions.map((session) => [session.id, session.userId]));
  const grouped = await prisma.chatMessage.groupBy({
    by: ["sessionId", "senderId"],
    where: {
      sessionId: { in: sessions.map((session) => session.id) },
      role: "user",
    },
    _max: { createdAt: true },
  });
  if (grouped.length === 0) return result;

  const posterOf = (row: (typeof grouped)[number]): string | null =>
    row.senderId ?? ownerBySession.get(row.sessionId) ?? null;

  const senderIds = [
    ...new Set(
      grouped
        .map((row) => posterOf(row))
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const users = await prisma.user.findMany({
    where: { id: { in: senderIds } },
    select: { id: true, name: true, username: true, image: true },
  });
  const byId = new Map(users.map((user) => [user.id, toChatParticipant(user)]));

  const ordered = [...grouped].sort((a, b) => {
    const aAt = a._max.createdAt?.getTime() ?? 0;
    const bAt = b._max.createdAt?.getTime() ?? 0;
    return bAt - aAt;
  });
  const seen = new Map<string, Set<string>>();
  for (const row of ordered) {
    const senderId = posterOf(row);
    if (!senderId || senderId === viewerId) continue;
    const person = byId.get(senderId);
    if (!person) continue;
    const already = seen.get(row.sessionId) ?? new Set<string>();
    if (already.has(person.id)) continue;
    already.add(person.id);
    seen.set(row.sessionId, already);
    const list = result.get(row.sessionId) ?? [];
    list.push(person);
    result.set(row.sessionId, list);
  }
  return result;
}
