import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import {
  closeShell,
  ShellUnavailableError,
  shellAvailability,
  startShell,
} from "@/lib/terminal/shell-sessions";

/**
 * POST /api/terminal?target=. open a shell on a workspace.
 *
 * The target is the token the file browser already uses: `user` for the user's
 * own workspace, `machine:<id>` for one of their servers. Opening the same
 * target twice hands back the shell that is already there, so a page that
 * remounts does not start a second one.
 *
 * GET /api/terminal/stream is how a reader follows it, and DELETE is how it
 * ends.
 */
export const POST = withSession(async ({ request, userId }) => {
  try {
    const shell = await startShell(userId, targetOf(request));
    return NextResponse.json({ shell });
  } catch (err) {
    if (err instanceof ShellUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to open a shell:", err);
    return NextResponse.json({ error: "Could not open the terminal" }, { status: 500 });
  }
});

/** GET /api/terminal?target=. whether this workspace can have a shell at all. */
export const GET = withSession(async ({ request, userId }) => {
  try {
    return NextResponse.json(await shellAvailability(userId, targetOf(request)));
  } catch (err) {
    console.error("Failed to check the terminal's availability:", err);
    return NextResponse.json({ error: "Could not check the terminal" }, { status: 500 });
  }
});

/** DELETE /api/terminal?target=. close the shell, whatever it is running. */
export const DELETE = withSession(async ({ request, userId }) => {
  return NextResponse.json({ closed: closeShell(userId, targetOf(request)) });
});

/** The workspace this request is about. */
function targetOf(request: NextRequest): string {
  return request.nextUrl.searchParams.get("target") ?? "";
}
