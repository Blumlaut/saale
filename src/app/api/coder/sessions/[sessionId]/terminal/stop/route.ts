import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { stopTerminalRun } from "@/lib/coder/terminal-runs";

/**
 * POST /api/coder/sessions/:id/terminal/stop. stop the chat's running command.
 *
 * The panel is not the only reason a command exists, so this is an endpoint
 * rather than a dropped connection. The exit reaches every reader the same way
 * as one the command produced itself.
 */
export const POST = withChatSessionAccess<{ sessionId: string }>(
  async ({ userId, params: { sessionId } }) => {
    const stopped = await stopTerminalRun(userId, sessionId);
    return NextResponse.json({ stopped });
  },
);
