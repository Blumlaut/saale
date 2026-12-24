import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { generatePullRequestDraft, PullRequestDraftError } from "@/lib/coder/pull-request-generate";

/** POST /api/coder/sessions/:id/pull-request/generate. A title and description for the branch. */
export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ sessionId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { sessionId } = await context.params;
  try {
    const draft = await generatePullRequestDraft(authResult.user.id, sessionId);
    return NextResponse.json({ draft });
  } catch (err) {
    if (err instanceof PullRequestDraftError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(`Failed to generate a pull request draft for chat ${sessionId}:`, err);
    return NextResponse.json({ error: "Could not generate a pull request draft" }, { status: 500 });
  }
}
