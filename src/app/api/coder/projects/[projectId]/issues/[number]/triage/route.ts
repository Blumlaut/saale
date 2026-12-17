import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { GithubRepoError } from "@/lib/coder/github-issues";
import { parseThreadNumber } from "@/lib/coder/issue-path";
import { CoderProjectError } from "@/lib/coder/project-error";
import { triageProjectThread } from "@/lib/coder/project-issues";

const triageSchema = z.object({
  kind: z.literal("issue").optional(),
});

/**
 * POST /api/coder/projects/:projectId/issues/:number/triage
 *
 * Read one issue now, whatever its triage was. The answer says the reading is
 * queued; the pane polls the thread and sees it land.
 */
export async function POST(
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

  const body = await request.json().catch((err: unknown) => {
    console.error(`Unreadable triage body for ${projectId}#${number}:`, err);
    return null;
  });
  const parsed = triageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Expected { kind?: 'issue' }" }, { status: 400 });
  }
  const kind = parsed.data.kind ?? "issue";

  try {
    const result = await triageProjectThread(authResult.user.id, projectId, kind, number);
    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof GithubRepoError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof CoderProjectError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(`Failed to start the triage of issue #${number} (${projectId}):`, err);
    return NextResponse.json({ error: "Could not start the triage" }, { status: 500 });
  }
}
