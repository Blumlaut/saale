import { NextResponse } from "next/server";
import { GitError } from "@/lib/coder/git";
import { loadProjectState } from "@/lib/coder/project-state";
import { withProjectAccess } from "@/lib/coder/project-route";

/**
 * GET /api/coder/projects/:projectId/status
 *
 * What the project page shows beside the chat list: the checkout's branch and
 * drift, the chats holding a pull request, the last commits, and the ports its
 * checkouts are serving. A project whose tree is not on disk answers with an
 * empty checkout rather than an error; the first chat builds it. The git runs in
 * the owner's workspace, which is where a member sees it too.
 */
export const GET = withProjectAccess(async ({ projectId, access }) => {
  try {
    const state = await loadProjectState(access.ownerId, projectId);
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
