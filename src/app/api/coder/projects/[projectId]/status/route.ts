import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { GitError } from "@/lib/coder/git";
import { loadProjectState } from "@/lib/coder/project-state";

/**
 * GET /api/coder/projects/:projectId/status
 *
 * What the project page shows beside the chat list: the checkout's branch and
 * drift, the chats holding a pull request, the last commits, and the ports its
 * checkouts are serving. A project whose tree is not on disk answers with an
 * empty checkout rather than an error; the first chat builds it.
 */
export const GET = withSession<{ projectId: string }>(async ({ userId, params: { projectId } }) => {
  try {
    const state = await loadProjectState(userId, projectId);
    if (!state) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(state);
  } catch (err) {
    if (err instanceof GitError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error(`Failed to read the state of project ${projectId}:`, err);
    return NextResponse.json({ error: "Could not read the project" }, { status: 500 });
  }
});
