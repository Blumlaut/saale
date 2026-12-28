import { NextResponse } from "next/server";
import { markSessionSeen } from "@/lib/cowork/seen";
import { withChatSessionAccess } from "@/lib/chat/route";
import { markChatSeen } from "@/lib/redis";

/**
 * POST /api/chat/sessions/:sessionId/seen. the chat is on screen right now, so
 * a reply that lands here should not be pushed to the user's other devices, and
 * the chat's unread dot clears for this viewer.
 */
export const POST = withChatSessionAccess(
  async ({ userId, viewerId, session, sessionId, isOwner }) => {
    await Promise.all([
      markSessionSeen(viewerId, session),
      ...(isOwner ? [markChatSeen(userId, sessionId)] : []),
    ]);

    return new NextResponse(null, { status: 204 });
  },
);
