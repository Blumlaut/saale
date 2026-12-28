import { NextResponse } from "next/server";
import { markChatRead } from "@/lib/chat/mark-read";
import { withChatSessionOwner } from "@/lib/chat/route";
import { markChatSeen } from "@/lib/redis";

/**
 * POST /api/chat/sessions/:sessionId/seen. the chat is on screen right now, so
 * a reply that lands here should not be pushed to the user's other devices, and
 * the chat's unread dot clears.
 */
export const POST = withChatSessionOwner(async ({ userId, sessionId }) => {
  await Promise.all([markChatSeen(userId, sessionId), markChatRead(userId, sessionId)]);

  return new NextResponse(null, { status: 204 });
});
