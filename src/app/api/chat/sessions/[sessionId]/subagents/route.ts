import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireChatSessionOwner } from "@/lib/auth";
import { listSubagents } from "@/lib/chat/subagents";

/**
 * GET /api/chat/sessions/:sessionId/subagents. The child chats this one
 * started, and what each of them is doing.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;

  const subagents = await listSubagents(authResult.userId, sessionId);
  return NextResponse.json({ subagents });
}
