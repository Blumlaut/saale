import { prisma } from "@/lib/db";
import { syncPooledAgentSession } from "@/lib/pi/sync-pooled-session";

/**
 * Write the model a chat answers with and apply it to the live agent.
 *
 * Shared by the session PATCH route and the `/model` command so both paths
 * change the model the same way: the pooled agent session is dropped, so the
 * next message rebuilds it with the new model and a prompt that names it.
 */
async function writeChatSessionModel(params: {
  userId: string;
  sessionId: string;
  /** The chat's own pick, or null for the model Settings names. */
  model: { provider: string; name: string } | null;
}): Promise<void> {
  const { userId, sessionId, model } = params;

  // User isolation: never trust the id alone.
  const session = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
  });
  if (!session) throw new Error("Chat session not found");

  const provider = model?.provider ?? null;
  const name = model?.name ?? null;
  if (session.modelProvider === provider && session.modelName === name) return;

  const updated = await prisma.chatSession.update({
    where: { id: session.id },
    data: {
      modelProvider: provider,
      modelName: name,
      // A user-initiated change is real activity. keep the session list honest.
      lastActivityAt: new Date(),
    },
  });

  await syncPooledAgentSession({ userId, sessionId, previous: session, updated });
}

/** Pin a chat to a model. */
export async function setChatSessionModel(params: {
  userId: string;
  sessionId: string;
  provider: string;
  name: string;
}): Promise<void> {
  return writeChatSessionModel({
    userId: params.userId,
    sessionId: params.sessionId,
    model: { provider: params.provider, name: params.name },
  });
}

/** Drop a chat's own pick, so it follows the model Settings names. */
export async function clearChatSessionModel(params: {
  userId: string;
  sessionId: string;
}): Promise<void> {
  return writeChatSessionModel({ ...params, model: null });
}
