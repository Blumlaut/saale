/**
 * Whose GitHub credential a run speaks with.
 *
 * A shared project's agent runs on the owner's workspace and tools. A command's
 * GitHub token belongs to the person whose message started the current run. A
 * run with no human sender (watcher, triage, chat_respond) uses the project
 * owner's connection. A subagent chat inherits the human sender of the run
 * that started its parent chain.
 */

import { prisma } from "@/lib/db";

/** The longest parent chain a subagent lookup follows. */
const MAX_PARENT_DEPTH = 8;

/** The account whose GitHub connection this chat's current run should use. */
export async function resolveGithubChatActor(sessionId: string, ownerId: string): Promise<string> {
  let current: string | null = sessionId;
  for (let depth = 0; depth < MAX_PARENT_DEPTH && current; depth += 1) {
    const run = await prisma.chatRun.findFirst({
      where: { sessionId: current, userId: ownerId },
      select: { messageId: true },
    });
    if (run) {
      const message = await prisma.chatMessage.findFirst({
        where: { id: run.messageId, sessionId: current, session: { userId: ownerId } },
        select: { role: true, senderId: true },
      });
      if (message?.role === "user" && message.senderId) return message.senderId;
    }
    const parent: { parentSessionId: string | null } | null = await prisma.chatSession.findFirst({
      where: { id: current, userId: ownerId },
      select: { parentSessionId: true },
    });
    current = parent?.parentSessionId ?? null;
  }
  return ownerId;
}
