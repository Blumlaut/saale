import type { ChatAttachment, ChatMessage } from "@prisma/client";
import type { AttachmentData, Message } from "@/components/chat/types";
import type { ChatParticipant } from "@/lib/cowork/types";
import { parseStoredToolCalls, redactToolCallsForShare } from "@/lib/chat/redact-tool-calls";
import { shareImageUrl } from "@/lib/chat/share-image-url";
import { parseTurnStats } from "@/lib/pi/turn-stats-schema";

/**
 * DB row → client message shape.
 *
 * Chat messages are rendered by the conversation view AND by the send queue,
 * so the mapping lives here instead of being duplicated per endpoint.
 */

export type ChatMessageWithAttachments = ChatMessage & { attachments: ChatAttachment[] };

/** A row that is guaranteed to be in the send queue. */
export type QueuedChatMessage = ChatMessageWithAttachments & { queuedAt: Date };

export function serializeAttachment(a: ChatAttachment): AttachmentData {
  return {
    id: a.id,
    storageId: a.storageId,
    fileName: a.fileName,
    mimeType: a.mimeType,
    size: a.size,
    ...(a.width !== null ? { width: a.width } : {}),
    ...(a.height !== null ? { height: a.height } : {}),
  };
}

/** The columns a share payload is built from. select exactly these. */
export type ShareableChatMessage = Pick<
  ChatMessage,
  | "id"
  | "role"
  | "content"
  | "thinking"
  | "errorMessage"
  | "toolCalls"
  | "parentMessageId"
  | "createdAt"
>;

/**
 * DB row → the message a public share page receives.
 *
 * Redaction happens here rather than at each call site: this is the only way a
 * share payload is built, so a new share endpoint inherits it instead of having
 * to remember it. Attachments and thinking are dropped for the same reason
 * they belong to the owner (compaction messages keep only their token count).
 */
export function serializeSharedChatMessage(message: ShareableChatMessage, token: string): Message {
  return {
    id: message.id,
    role: message.role as Message["role"],
    content: message.content,
    thinking: undefined,
    errorMessage: message.errorMessage || undefined,
    toolCalls: message.toolCalls
      ? redactToolCallsForShare(parseStoredToolCalls(message.toolCalls)).map((tc) => {
          const { image, ...call } = tc;
          return {
            ...call,
            status: tc.isError ? ("error" as const) : ("completed" as const),
            // A rendered picture is fetched through this chat's own token.
            ...(image ? { image: { ...image, src: shareImageUrl(token, tc.id) } } : {}),
          };
        })
      : undefined,
    parentMessageId: message.parentMessageId || undefined,
    createdAt: message.createdAt.toISOString(),
    attachments: undefined,
    ...(message.role === "compaction"
      ? { compaction: { tokensBefore: message.thinking ? parseInt(message.thinking, 10) : 0 } }
      : {}),
  };
}

export function serializeChatMessage(
  message: ChatMessageWithAttachments,
  sender?: ChatParticipant | null,
): Message {
  return {
    id: message.id,
    role: message.role as Message["role"],
    content: message.content,
    thinking: message.thinking || undefined,
    errorMessage: message.errorMessage || undefined,
    toolCalls: message.toolCalls
      ? JSON.parse(message.toolCalls).map((tc: { isError?: boolean; status?: string }) => ({
          ...tc,
          // A command's render writes its card before it runs, so the row can
          // say it is in progress; every other row was executed when saved.
          status: tc.isError
            ? ("error" as const)
            : tc.status === "running"
              ? ("running" as const)
              : ("completed" as const),
        }))
      : undefined,
    parentMessageId: message.parentMessageId || undefined,
    createdAt: message.createdAt.toISOString(),
    ...(sender ? { sender } : {}),
    ...(message.stats ? { stats: parseTurnStats(message.stats) } : {}),
    attachments: message.attachments.map(serializeAttachment),
    ...(message.role === "compaction"
      ? { compaction: { tokensBefore: message.thinking ? parseInt(message.thinking, 10) : 0 } }
      : {}),
  };
}
