import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonOrEmpty } from "@/lib/api-body";
import { withChatSessionAccess } from "@/lib/chat/route";
import { createPullRequest, PullRequestError, syncPullRequest } from "@/lib/coder/pull-request";

/**
 * GET /api/coder/sessions/:id/pull-request. The pull request the chat's branch
 * is on, or null.
 *
 * Asked on its own, not as part of the status read: `gh` talks to the forge, and
 * a panel that refreshed its changes every 20 seconds must not cost a network
 * round trip for a badge. What the forge answers is also what the landing page
 * reads, so it is written down on the chat row here. `gh` answers with the
 * signed-in viewer's own GitHub credential.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  async ({ userId, viewerId, params: { sessionId } }) => {
    const pullRequest = await syncPullRequest(userId, sessionId, viewerId);
    return NextResponse.json({ pullRequest });
  },
);

const createSchema = z.object({
  draft: z.boolean().default(false),
  title: z.string().trim().max(256).optional(),
  body: z.string().max(20000).optional(),
});

/** POST /api/coder/sessions/:id/pull-request. Open one for the branch. */
export const POST = withChatSessionAccess<{ sessionId: string }>(
  async ({ request, userId, viewerId, params: { sessionId } }) => {
    const body = await readJsonOrEmpty(request, `pull request body for ${sessionId}`);
    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return NextResponse.json({ error: "Expected { draft?, title?, body? }" }, { status: 400 });
    }

    try {
      const pullRequest = await createPullRequest(
        userId,
        sessionId,
        { draft: parsed.data.draft, title: parsed.data.title, body: parsed.data.body },
        viewerId,
      );
      return NextResponse.json({ pullRequest });
    } catch (err) {
      if (err instanceof PullRequestError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      console.error(`Failed to open a pull request for chat ${sessionId}:`, err);
      return NextResponse.json({ error: "Could not open a pull request" }, { status: 500 });
    }
  },
);
