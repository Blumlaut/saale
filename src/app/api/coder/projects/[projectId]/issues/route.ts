import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { GithubRepoError, isThreadStateFilter } from "@/lib/coder/github-issues";
import { loadProjectIssues } from "@/lib/coder/project-issues";

/**
 * GET /api/coder/projects/:projectId/issues
 *
 * The project's GitHub issues and pull requests, each with its triage. A
 * project whose remote is not a public GitHub repository answers with no repo
 * and no threads; `?refresh=1` skips the one-minute reading cache.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { projectId } = await context.params;
  const params = request.nextUrl.searchParams;
  const rawState = params.get("state");
  if (rawState !== null && !isThreadStateFilter(rawState)) {
    return NextResponse.json({ error: "state must be open, closed or all" }, { status: 400 });
  }
  const state = rawState ?? "open";

  try {
    const body = await loadProjectIssues(authResult.user.id, projectId, {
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
}
