import { NextResponse } from "next/server";
import { promptPickerItemsForChat } from "@/lib/prompts/chat";
import { withChatSessionAccess } from "@/lib/chat/route";

/**
 * GET /api/chat/sessions/:sessionId/prompts. The prompts this chat offers, the
 * user's own plus the ones in its checkout's `.pi/prompts`, which the composer
 * lists under its `/` menu.
 */
export const GET = withChatSessionAccess(async ({ userId, session, isOwner }) => {
  const prompts = await promptPickerItemsForChat(userId, session, { includePersonal: isOwner });
  return NextResponse.json({ prompts });
});
