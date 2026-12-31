/**
 * Opening a side chat: a scout child the user started from the Agents panel.
 *
 * It inherits the parent's model, project and thinking level, and runs as a
 * scout, so it reads and answers and changes nothing. It peeks at the parent
 * with `parent_chat` instead of copying the conversation in.
 */

import { prisma } from "@/lib/db";
import { MAX_SUBAGENT_DEPTH } from "@/lib/pi/subagent-roles";
import { isCategoryEnabled } from "@/lib/pi/tool-categories";
import { loadChatToolConfigState } from "./tool-config";
import { createChatSessionRow } from "./create-session";
import { SIDE_CHAT_ORIGIN } from "./origins";

export class SideChatError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function createSideChat(
  userId: string,
  parentSessionId: string,
  title?: string,
): Promise<{ id: string; title: string }> {
  const parent = await prisma.chatSession.findFirst({
    where: { id: parentSessionId, userId },
    select: {
      id: true,
      projectId: true,
      modelProvider: true,
      modelName: true,
      thinkingLevel: true,
      parentSessionId: true,
      runDepth: true,
      toolConfig: true,
    },
  });
  if (!parent) throw new SideChatError("This chat no longer exists", 404);
  if (parent.parentSessionId || (parent.runDepth ?? 0) + 1 > MAX_SUBAGENT_DEPTH) {
    throw new SideChatError("A side chat belongs to a top-level chat", 409);
  }

  const tools = await loadChatToolConfigState(userId, parent);
  if (!isCategoryEnabled(tools.effective, "subagent")) {
    throw new SideChatError("Subagents are switched off for this chat", 403);
  }

  return createChatSessionRow(userId, {
    title: title?.trim() || "Side chat",
    modelProvider: parent.modelProvider,
    modelName: parent.modelName,
    thinkingLevel: parent.thinkingLevel,
    projectId: parent.projectId,
    parentSessionId: parent.id,
    agentRole: "scout",
    runDepth: (parent.runDepth ?? 0) + 1,
    origin: SIDE_CHAT_ORIGIN,
  });
}
