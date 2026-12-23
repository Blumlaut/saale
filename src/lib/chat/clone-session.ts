/**
 * Writing a chat that already has its conversation.
 *
 * A copy and a fork both start a chat from another chat's rows, so the insert
 * is shared: one insert that creates the session and its messages. Model,
 * thinking level and tool categories are passed as they are so the new chat
 * answers the way the one it came from did.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sanitizeChatTitle } from "./create-session";
import { newId } from "@/lib/ids";

/**
 * An attachment a clone re-points at the same file under a new public id.
 *
 * The bytes are shared: the storage path is copied, so the file goes when its
 * last row does (see `attachmentPathsToDelete`).
 */
export interface ClonedAttachment {
  fileName: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  storagePath: string;
}

/** A message row a clone writes. */
export interface ClonedMessage {
  role: string;
  content: string;
  thinking?: string | null | undefined;
  toolCalls?: string | null | undefined;
  errorMessage?: string | null | undefined;
  parentMessageId?: string | null | undefined;
  createdAt: Date;
  stats?: Prisma.InputJsonValue | null | undefined;
  attachments?: readonly ClonedAttachment[] | undefined;
}

export interface ClonedSessionInput {
  userId: string;
  /** Named up front by a fork, whose transcript lands in this id's directory. */
  id: string;
  title: string;
  /** "user" for a clone: the title job must not rename the chat it came from. */
  titleSource: string;
  temporary: boolean;
  modelProvider: string | null;
  modelName: string | null;
  thinkingLevel: string;
  toolConfig?: Prisma.InputJsonValue | undefined;
  projectId?: string | null | undefined;
  /** The share a copy was made from, which is also its idempotency key. */
  sourceShareToken?: string | null | undefined;
  /**
   * Where memory extraction should resume. A fork sets it to the message it
   * ends on, so the history it shares with the source is not read twice.
   */
  lastSummarizedAt?: Date | null | undefined;
  /** The conversation to write, oldest first. */
  messages: readonly ClonedMessage[];
}

/** Create the chat and its messages in one transaction. */
export async function insertClonedSession(input: ClonedSessionInput): Promise<{ id: string }> {
  // One stamp for both columns, so the chat does not start unread: the DB's
  // now() default for lastActivityAt would otherwise land after lastSeenAt.
  const now = new Date();
  return prisma.chatSession.create({
    data: {
      id: input.id,
      userId: input.userId,
      title: sanitizeChatTitle(input.title),
      titleSource: input.titleSource,
      temporary: input.temporary,
      modelProvider: input.modelProvider,
      modelName: input.modelName,
      thinkingLevel: input.thinkingLevel,
      messageCount: input.messages.length,
      lastActivityAt: now,
      // The user made this chat just now, so it starts read like any they open.
      lastSeenAt: now,
      ...(input.toolConfig === undefined ? {} : { toolConfig: input.toolConfig }),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.sourceShareToken ? { sourceShareToken: input.sourceShareToken } : {}),
      ...(input.lastSummarizedAt ? { lastSummarizedAt: input.lastSummarizedAt } : {}),
      messages: {
        create: input.messages.map((message) => ({
          id: newId(),
          role: message.role,
          content: message.content,
          thinking: message.thinking ?? null,
          toolCalls: message.toolCalls ?? null,
          errorMessage: message.errorMessage ?? null,
          parentMessageId: message.parentMessageId ?? null,
          createdAt: message.createdAt,
          ...(message.stats ? { stats: message.stats } : {}),
          ...(message.attachments?.length
            ? {
                attachments: {
                  create: message.attachments.map((attachment) => ({
                    id: newId(),
                    storageId: newId(),
                    ...attachment,
                  })),
                },
              }
            : {}),
        })),
      },
    },
    select: { id: true },
  });
}
