import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { withChatSessionAccess } from "@/lib/chat/route";
import { publishSessionNotice } from "@/lib/pi/session-events";

/**
 * POST /api/chat/sessions/:sessionId/typing. tell the other viewers of a chat
 * that this account is typing. Nothing is stored.
 */
export const POST = withChatSessionAccess(async ({ sessionId, viewerId }) => {
  const user = await prisma.user.findUnique({
    where: { id: viewerId },
    select: { name: true, username: true },
  });
  const name = user?.name?.trim() || user?.username || "Saale user";

  try {
    await publishSessionNotice(sessionId, "typing", { userId: viewerId, name });
  } catch (err) {
    console.error(`Failed to publish typing notice for session ${sessionId}:`, err);
  }

  return new NextResponse(null, { status: 204 });
});
