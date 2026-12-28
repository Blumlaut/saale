import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { withChatSessionOwner } from "@/lib/chat/route";

/**
 * GET /api/chat/sessions/:sessionId/automations. the automations that answer in
 * this conversation, for the chat's linked panel.
 */
export const GET = withChatSessionOwner(async ({ sessionId, userId }) => {
  const watchers = await prisma.scriptWatcher.findMany({
    where: { sessionId, userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      enabled: true,
      cronExpression: true,
      lastTickAt: true,
      lastFiredAt: true,
      lastError: true,
      fireCount: true,
    },
  });

  return NextResponse.json({
    watchers: watchers.map((watcher) => ({
      id: watcher.id,
      name: watcher.name,
      enabled: watcher.enabled,
      cronExpression: watcher.cronExpression,
      lastTickAt: watcher.lastTickAt?.toISOString() ?? null,
      lastFiredAt: watcher.lastFiredAt?.toISOString() ?? null,
      lastError: watcher.lastError,
      fireCount: watcher.fireCount,
    })),
  });
});
