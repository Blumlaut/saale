import { withSession } from "@/lib/chat/route";
import { attachShell, type ShellEvent } from "@/lib/terminal/shell-sessions";
import { streamTerminalSse } from "@/lib/terminal/sse-stream";

/**
 * GET /api/terminal/stream?target=. follow a shell's output.
 *
 * Server-sent events because a shell prints for as long as it is open, and this
 * connection is only a reader: closing it stops nothing. What the shell printed
 * before the reader arrived is replayed first, so reopening the tab shows the
 * session it left.
 */
export const GET = withSession(({ request, userId }) => {
  const target = request.nextUrl.searchParams.get("target") ?? "";
  return streamTerminalSse<ShellEvent>({
    label: target,
    attach: (listen) => attachShell(userId, target, listen),
    endsOn: (event) => event.type === "closed",
  });
});
