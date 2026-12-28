import { withChatSessionAccess } from "@/lib/chat/route";
import { attachTerminalRun, type TerminalRunEvent } from "@/lib/coder/terminal-runs";
import { streamTerminalSse } from "@/lib/terminal/sse-stream";

/**
 * GET /api/coder/sessions/:id/terminal/stream. watch the chat's terminal run.
 *
 * Server-sent events because output arrives for as long as the command runs. The
 * run belongs to the chat, so this connection is only a reader: closing it stops
 * nothing. A run that already printed replays before the live output starts, so
 * reopening the panel shows what happened while it was closed.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  ({ userId, params: { sessionId } }) =>
    streamTerminalSse<TerminalRunEvent>({
      label: `chat ${sessionId}`,
      attach: (listen) => attachTerminalRun(userId, sessionId, listen),
      endsOn: (event) => event.type === "exit" || event.type === "error",
    }),
);
