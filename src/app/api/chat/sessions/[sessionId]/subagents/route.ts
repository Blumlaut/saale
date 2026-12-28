import { NextResponse } from "next/server";
import { listSubagents } from "@/lib/chat/subagents";
import { withChatSessionOwner } from "@/lib/chat/route";

/**
 * GET /api/chat/sessions/:sessionId/subagents. The child chats this one
 * started, and what each of them is doing.
 */
export const GET = withChatSessionOwner(async ({ userId, sessionId }) => {
  const subagents = await listSubagents(userId, sessionId);
  return NextResponse.json({ subagents });
});
