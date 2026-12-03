/**
 * Reading a chat's Pi transcript entries.
 *
 * The DB rows and the transcript entries are written in the same order, in the
 * same turns, but they carry no id linking one to the other. Pairing them means
 * asking an entry what it says and what it asked the tools for, which is what
 * the rewind and the fork both do.
 */

import type { SessionEntry, SessionMessageEntry } from "@earendil-works/pi-coding-agent";

/** Plain text of a transcript entry's message ("" when it has none). */
export function messageText(entry: SessionMessageEntry): string {
  const { content } = entry.message as { content?: unknown };
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: string; text?: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text",
    )
    .map((block) => block.text ?? "")
    .join("");
}

/** The ids of the tool calls this entry asked for, in order. */
export function toolCallIdsOf(entry: SessionMessageEntry): string[] {
  const { content } = entry.message as { content?: unknown };
  if (!Array.isArray(content)) return [];
  return content
    .filter(
      (block): block is { type: string; id?: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "toolCall",
    )
    .map((block) => block.id ?? "")
    .filter((id) => id !== "");
}

export function isUserMessage(entry: SessionEntry): entry is SessionMessageEntry {
  return entry.type === "message" && entry.message.role === "user";
}

export function isAssistantMessage(entry: SessionEntry): entry is SessionMessageEntry {
  return entry.type === "message" && entry.message.role === "assistant";
}
