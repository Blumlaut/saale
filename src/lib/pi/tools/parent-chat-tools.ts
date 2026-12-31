/**
 * The peek a side chat gets into the chat that started it.
 *
 * A side chat starts empty, so it reads its parent on demand: no query gives
 * the first request and the latest turns, a query searches only that chat.
 * Nothing else in the account is reachable from here.
 */

import { Type } from "typebox";
import { prisma } from "@/lib/db";
import { searchParentChatMessages } from "@/lib/search/sources";
import { defineStructuredTool } from "./tool-result";

const DEFAULT_RECENT_LIMIT = 10;
const MAX_RECENT_LIMIT = 30;
const MAX_MESSAGE_CHARS = 1500;

const PARENT_CHAT_OUTPUT_SCHEMA = Type.Object({
  mode: Type.Union([Type.Literal("overview"), Type.Literal("search")]),
  messages: Type.Array(
    Type.Object({
      id: Type.String(),
      role: Type.String(),
      content: Type.String(),
      date: Type.String(),
    }),
  ),
});

function bound(content: string): string {
  return content.length > MAX_MESSAGE_CHARS ? `${content.slice(0, MAX_MESSAGE_CHARS)}…` : content;
}

export function createParentChatTool(userId: string, parentSessionId: string) {
  return defineStructuredTool({
    name: "parent_chat",
    label: "Peek at Main Chat",
    description:
      "Read the main chat that started this side chat. With no query, returns its first request and its most recent turns. " +
      "With a query, returns the matching messages from that chat only. Use it before answering a question about the main chat.",
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description:
            "Words to search for in the main chat. Omit for the first request and the latest turns.",
        }),
      ),
      limit: Type.Optional(
        Type.Integer({
          description: "How many recent turns to return. Default: 10.",
          default: DEFAULT_RECENT_LIMIT,
        }),
      ),
    }),
    outputSchema: PARENT_CHAT_OUTPUT_SCHEMA,
    execute: async (_toolCallId: string, params: { query?: string; limit?: number }) => {
      const query = params.query?.trim() ?? "";
      if (query) {
        const hits = await searchParentChatMessages(userId, parentSessionId, query, 20);
        const messages = hits.map((hit) => ({
          id: hit.id,
          role: hit.role,
          content: bound(hit.content),
          date: hit.createdAt.toISOString(),
        }));
        const mode = "search" as const;
        return {
          value: { mode, messages },
          text: messages.length
            ? messages
                .map((message) => `[${message.role} ${message.date}] ${message.content}`)
                .join("\n\n")
            : `No matches for "${query}" in the main chat.`,
          details: { count: messages.length },
        };
      }

      const limit = Math.min(Math.max(params.limit ?? DEFAULT_RECENT_LIMIT, 1), MAX_RECENT_LIMIT);
      const [first, recentDesc] = await Promise.all([
        prisma.chatMessage.findFirst({
          where: { sessionId: parentSessionId, queuedAt: null, role: "user" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, role: true, content: true, createdAt: true },
        }),
        prisma.chatMessage.findMany({
          where: {
            sessionId: parentSessionId,
            queuedAt: null,
            role: { in: ["user", "assistant"] },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit,
          select: { id: true, role: true, content: true, createdAt: true },
        }),
      ]);
      const recent = recentDesc.reverse();
      const byId = new Map<string, (typeof recent)[number]>();
      if (first) byId.set(first.id, first);
      for (const message of recent) byId.set(message.id, message);
      const messages = [...byId.values()]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((message) => ({
          id: message.id,
          role: message.role,
          content: bound(message.content),
          date: message.createdAt.toISOString(),
        }));
      const mode = "overview" as const;
      return {
        value: { mode, messages },
        text: messages.length
          ? messages
              .map((message) => `[${message.role} ${message.date}] ${message.content}`)
              .join("\n\n")
          : "The main chat has no messages yet.",
        details: { count: messages.length },
      };
    },
  });
}
