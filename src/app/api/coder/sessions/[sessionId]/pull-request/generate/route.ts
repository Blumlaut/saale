import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { generatePullRequestDraft, PullRequestDraftError } from "@/lib/coder/pull-request-generate";

/** POST /api/coder/sessions/:id/pull-request/generate. A title and description for the branch. */
export const POST = withChatSessionAccess<{ sessionId: string }>(
  async ({ userId, params: { sessionId } }) => {
    try {
      const draft = await generatePullRequestDraft(userId, sessionId);
      return NextResponse.json({ draft });
    } catch (err) {
      if (err instanceof PullRequestDraftError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      console.error(`Failed to generate a pull request draft for chat ${sessionId}:`, err);
      return NextResponse.json(
        { error: "Could not generate a pull request draft" },
        { status: 500 },
      );
    }
  },
);
