/**
 * Forking a chat: a new chat holding the conversation up to one of its answers.
 *
 * Both halves have to be cut at the same point. The rows are what the UI shows,
 * and the Pi transcript is what the agent reads, so a fork that copied one and
 * not the other would either show a history its agent cannot see or answer from
 * one the user never had.
 */

import fs from "node:fs/promises";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionDir } from "@/lib/pi/agent-pool";
import { isSessionActive } from "@/lib/redis";
import { ForkPointMissingError, forkTranscript } from "@/lib/pi/fork-transcript";
import { chatHref } from "./chat-href";
import { insertClonedSession } from "./clone-session";
import { newId } from "@/lib/ids";

/** Why a chat cannot be forked at the message that was picked. */
export type ForkRefusal =
  | "chat-not-found"
  | "subagent-chat"
  | "chat-busy"
  | "not-an-answer"
  | "no-transcript"
  | "fork-point-missing";

export class ForkRefusedError extends Error {
  constructor(readonly reason: ForkRefusal) {
    super(`Cannot fork the chat: ${reason}`);
    this.name = "ForkRefusedError";
  }
}

export interface ForkedChat {
  id: string;
  /** The new chat's page, so the caller does not have to know where a chat lives. */
  href: string;
}

/** The tool call ids a stored turn recorded, or none when the column is not one. */
function savedToolCallIds(toolCalls: string | null): string[] {
  if (!toolCalls) return [];
  try {
    const parsed: unknown = JSON.parse(toolCalls);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((call) => (call as { id?: unknown }).id)
      .filter((id): id is string => typeof id === "string" && id !== "");
  } catch (err) {
    console.error("Ignoring unreadable tool calls on a forked turn:", err);
    return [];
  }
}

/**
 * Start a chat from another chat's conversation, ending on the given answer.
 *
 * Queued prompts are left behind: they are not part of the conversation yet.
 * A project's chat keeps its project, so the new chat builds its own worktree
 * when it is first used.
 */
export async function forkChatSession(input: {
  userId: string;
  sessionId: string;
  /** The assistant message the fork ends on. */
  messageId: string;
}): Promise<ForkedChat> {
  const { userId, sessionId, messageId } = input;

  const source = await prisma.chatSession.findFirst({
    where: { id: sessionId, userId },
    select: {
      title: true,
      temporary: true,
      modelProvider: true,
      modelName: true,
      thinkingLevel: true,
      toolConfig: true,
      projectId: true,
      parentSessionId: true,
    },
  });
  if (!source) throw new ForkRefusedError("chat-not-found");

  // A subagent is a step in its parent's run, so its chat is not one to branch.
  if (source.parentSessionId) throw new ForkRefusedError("subagent-chat");

  // The transcript grows while a run is in flight, so the point to cut at is
  // not settled until the turn ends.
  if (await isSessionActive(userId, sessionId)) throw new ForkRefusedError("chat-busy");

  const messages = await prisma.chatMessage.findMany({
    where: { sessionId, queuedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { attachments: true },
  });

  const forkIndex = messages.findIndex((message) => message.id === messageId);
  if (forkIndex === -1) throw new ForkRefusedError("chat-not-found");
  if (messages[forkIndex]!.role !== "assistant") throw new ForkRefusedError("not-an-answer");

  const kept = messages.slice(0, forkIndex + 1);
  const turns = kept.filter((message) => message.role === "assistant");
  const id = newId();
  const targetDir = getSessionDir(userId, id);

  let transcript: string | null;
  try {
    transcript = await forkTranscript({
      sourceDir: getSessionDir(userId, sessionId),
      targetDir,
      turns: turns.map((turn) => ({
        content: turn.content,
        toolCallIds: savedToolCallIds(turn.toolCalls),
      })),
      forkIndex: turns.length - 1,
    });
  } catch (err) {
    if (err instanceof ForkPointMissingError) {
      console.error(`Failed to fork chat ${sessionId}:`, err);
      throw new ForkRefusedError("fork-point-missing");
    }
    throw err;
  }
  if (!transcript) throw new ForkRefusedError("no-transcript");

  try {
    await insertClonedSession({
      id,
      userId,
      title: source.title,
      titleSource: "user",
      temporary: source.temporary,
      modelProvider: source.modelProvider,
      modelName: source.modelName,
      thinkingLevel: source.thinkingLevel,
      toolConfig: source.toolConfig ?? undefined,
      projectId: source.projectId,
      // Memory extraction picks up where the source chat left off, so the
      // conversation both chats share is not read a second time.
      lastSummarizedAt: messages[forkIndex]!.createdAt,
      messages: kept.map((message) => ({
        role: message.role,
        content: message.content,
        thinking: message.thinking,
        toolCalls: message.toolCalls,
        errorMessage: message.errorMessage,
        parentMessageId: message.parentMessageId,
        createdAt: message.createdAt,
        stats: message.stats as Prisma.InputJsonValue | null,
        attachments: message.attachments.map((attachment) => ({
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          size: attachment.size,
          width: attachment.width,
          height: attachment.height,
          storagePath: attachment.storagePath,
        })),
      })),
    });
  } catch (err) {
    // The chat was never created, so its transcript must not be left behind.
    await fs.rm(targetDir, { recursive: true, force: true }).catch((cleanup: unknown) => {
      console.error(`Failed to remove the forked transcript at ${targetDir}:`, cleanup);
    });
    throw err;
  }

  return { id, href: chatHref(source.projectId, id) };
}
