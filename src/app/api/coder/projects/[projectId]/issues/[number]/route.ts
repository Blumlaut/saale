import { NextResponse } from "next/server";
import { GithubRepoError } from "@/lib/github";
import { isThreadKind } from "@/lib/coder/issue-path";
import { loadProjectThread } from "@/lib/coder/project-issues";
import { withThreadRoute } from "@/lib/coder/thread-route";

/**
 * GET /api/coder/projects/:projectId/issues/:number?kind=issue|pr
 *
 * One issue or pull request with its body, its comments and where its triage
 * stands. `?refresh=1` skips the reading cache.
 */
export const GET = withThreadRoute(async ({ request, userId, projectId, number }) => {
  const rawKind = request.nextUrl.searchParams.get("kind") ?? "issue";
  if (!isThreadKind(rawKind)) {
    return NextResponse.json({ error: "kind must be issue or pr" }, { status: 400 });
  }

  try {
    const body = await loadProjectThread(userId, projectId, rawKind, number, {
      refresh: request.nextUrl.searchParams.get("refresh") === "1",
    });
    if (!body) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!body.repo) {
      return NextResponse.json(
        { error: "This project has no public GitHub repository" },
        { status: 404 },
      );
    }
    if (!body.thread) {
      return NextResponse.json(
        { error: body.error ?? "GitHub did not answer with that thread" },
        { status: 404 },
      );
    }
    return NextResponse.json(body);
  } catch (err) {
    if (err instanceof GithubRepoError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(`Failed to read ${rawKind} #${number} of project ${projectId}:`, err);
    return NextResponse.json({ error: "Could not read this issue" }, { status: 500 });
  }
});
