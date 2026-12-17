import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { GithubRepoError } from "@/lib/coder/github-issues";
import { isThreadKind, parseThreadNumber } from "@/lib/coder/issue-path";
import { loadProjectThread } from "@/lib/coder/project-issues";

/**
 * GET /api/coder/projects/:projectId/issues/:number?kind=issue|pr
 *
 * One issue or pull request with its body, its comments and where its triage
 * stands. `?refresh=1` skips the reading cache.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; number: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { projectId, number: rawNumber } = await context.params;
  const number = parseThreadNumber(rawNumber);
  if (number === null) {
    return NextResponse.json({ error: "Not a GitHub issue number" }, { status: 400 });
  }
  const rawKind = request.nextUrl.searchParams.get("kind") ?? "issue";
  if (!isThreadKind(rawKind)) {
    return NextResponse.json({ error: "kind must be issue or pr" }, { status: 400 });
  }

  try {
    const body = await loadProjectThread(authResult.user.id, projectId, rawKind, number, {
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
}
