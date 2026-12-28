import { compactChatSession, compactionOutcome } from "@/lib/chat/compact-chat";
import type { CommandHandler } from "../types";

/** `/compact`. summarise the conversation to free up context. */
export const compactHandler: CommandHandler = {
  run: async (ctx) => {
    if (!ctx.sessionId) {
      return { message: "This message doesn't belong to a chat yet.", tone: "info" };
    }
    if (ctx.surface === "web" && ctx.canManageChat === false) {
      return {
        message: "Only the chat's owner or creator can compact this chat.",
        tone: "error",
      };
    }

    return compactionOutcome(
      await compactChatSession({ userId: ctx.userId, sessionId: ctx.sessionId }),
    );
  },
};
