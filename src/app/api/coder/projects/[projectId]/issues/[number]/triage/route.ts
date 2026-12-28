import { NextResponse } from "next/server";
import { z } from "zod";
import { GithubRepoError } from "@/lib/github";
import { CoderProjectError } from "@/lib/coder/project-error";
import { triageProjectThread } from "@/lib/coder/project-issues";
import { withThreadRoute } from "@/lib/coder/thread-route";

const triageSchema = z.object({
  kind: z.literal("issue").optional(),
});

/**
 * POST /api/coder/projects/:projectId/issues/:number/triage
 *
 * Read one issue now, whatever its triage was. The answer says the reading is
 * queued; the pane polls the thread and sees it land.
 */
export const POST = withThreadRoute(async ({ request, userId, projectId, number }) => {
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
    const result = await triageProjectThread(userId, projectId, kind, number);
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
});
