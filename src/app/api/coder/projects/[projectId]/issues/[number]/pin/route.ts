import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { GithubRepoError } from "@/lib/coder/github-issues";
import { parseThreadNumber, THREAD_KINDS } from "@/lib/coder/issue-path";
import { setProjectThreadPin } from "@/lib/coder/project-issues";

const pinSchema = z.object({
  kind: z.enum(THREAD_KINDS),
  pinned: z.boolean(),
});

/**
 * PUT /api/coder/projects/:projectId/issues/:number/pin
 *
 * Pin an issue or pull request to the project's rail, or take the pin away.
 * The answer is the project's pins, newest first.
 */
export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; number: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { projectId, number } = await context.params;
  const threadNumber = parseThreadNumber(number);
  if (threadNumber === null) {
    return NextResponse.json({ error: "Not a thread number." }, { status: 400 });
  }

  const body = await request.json().catch((err: unknown) => {
    console.error(`Unreadable pin body for ${projectId}#${number}:`, err);
    return null;
  });
  const parsed = pinSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Expected { kind: "issue" | "pr", pinned: boolean }' },
      { status: 400 },
    );
  }

  try {
    const pins = await setProjectThreadPin(
      authResult.user.id,
      projectId,
      parsed.data.kind,
      threadNumber,
      parsed.data.pinned,
    );
    if (!pins) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ pins });
  } catch (err) {
    if (err instanceof GithubRepoError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(
      `Failed to change the pin of ${parsed.data.kind} #${threadNumber} (${projectId}):`,
      err,
    );
    return NextResponse.json({ error: "Could not change the pin" }, { status: 500 });
  }
}
