import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { suggestPullRequestTitle } from "@/lib/coder/pull-request";

/**
 * GET /api/coder/sessions/:id/pull-request/suggestion. The title a one-commit
 * branch's pull request takes, and null for any other branch.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  async ({ userId, params: { sessionId } }) => {
    const title = await suggestPullRequestTitle(userId, sessionId);
    return NextResponse.json({ title });
  },
);
