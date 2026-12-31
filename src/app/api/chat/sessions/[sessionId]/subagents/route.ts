import { NextResponse } from "next/server";
import { listSubagents } from "@/lib/chat/subagents";
import { createSideChat, SideChatError } from "@/lib/chat/create-side-chat";
import { withChatSessionAccess, withChatSessionOwner } from "@/lib/chat/route";

/**
 * GET /api/chat/sessions/:sessionId/subagents. The child chats this one
 * started, and what each of them is doing.
 */
export const GET = withChatSessionAccess(async ({ userId, sessionId }) => {
  const subagents = await listSubagents(userId, sessionId);
  return NextResponse.json({ subagents });
});

/** POST /api/chat/sessions/:sessionId/subagents. Open a side chat on this one. */
export const POST = withChatSessionOwner(async ({ request, userId, sessionId }) => {
  let title: string | undefined;
  try {
    const body = (await request.json()) as { title?: unknown };
    if (typeof body.title === "string") title = body.title;
  } catch {
    // An empty body opens an unnamed side chat.
  }
  try {
    const child = await createSideChat(userId, sessionId, title);
    return NextResponse.json({ subagent: child }, { status: 201 });
  } catch (err) {
    if (err instanceof SideChatError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(`Failed to open a side chat on ${sessionId}:`, err);
    return NextResponse.json({ error: "Could not open a side chat" }, { status: 500 });
  }
});
