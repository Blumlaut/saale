import { NextResponse } from "next/server";
import { stopChatGeneration } from "@/lib/chat/stop-generation";
import { withChatSessionAccess } from "@/lib/chat/route";

/**
 * POST /api/chat/sessions/:sessionId/stop. explicitly cancel an in-progress
 * generation.
 *
 * Different from client disconnect (navigation/refresh). this is a
 * user-initiated "stop" that aborts the LLM, clears the active session flag
 * immediately, and pauses the send queue until the user sends or pushes
 * something. The work lives in `stopChatGeneration` so the `/stop` slash
 * command stops a run exactly the same way.
 */
export const POST = withChatSessionAccess(async ({ userId, sessionId }) => {
  await stopChatGeneration(userId, sessionId);
  return NextResponse.json({ stopped: true });
});
