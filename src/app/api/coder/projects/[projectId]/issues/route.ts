import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { GithubRepoError, isThreadStateFilter } from "@/lib/github";
import { loadProjectIssues } from "@/lib/coder/project-issues";

/**
 * GET /api/coder/projects/:projectId/issues
 *
 * The project's GitHub issues and pull requests, each with its triage. A
 * project whose remote is not a public GitHub repository answers with no repo
 * and no threads; `?refresh=1` skips the one-minute reading cache.
 */
export const GET = withSession<{ projectId: string }>(
  async ({ request, userId, params: { projectId } }) => {
    const params = request.nextUrl.searchParams;
    const rawState = params.get("state");
    if (rawState !== null && !isThreadStateFilter(rawState)) {
      return NextResponse.json({ error: "state must be open, closed or all" }, { status: 400 });
    }
    const state = rawState ?? "open";

    try {
      const body = await loadProjectIssues(userId, projectId, {
        state,
        refresh: params.get("refresh") === "1",
      });
      if (!body) return NextResponse.json({ error: "Not found" }, { status: 404 });
      return NextResponse.json(body);
    } catch (err) {
      if (err instanceof GithubRepoError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      console.error(`Failed to read the GitHub threads of project ${projectId}:`, err);
      return NextResponse.json(
        { error: "Could not read the project's GitHub issues" },
        { status: 500 },
      );
    }
  },
);
