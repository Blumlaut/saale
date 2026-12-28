import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { loadChatCheckout } from "@/lib/coder/checkout";
import { GitError, readBranches } from "@/lib/coder/git";

/**
 * GET /api/coder/sessions/:id/branches. The branches the checkout can switch to.
 *
 * Asked when the branch menu opens rather than with every status read: the menu
 * is opened rarely and a branch list is a git call nobody else needs.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  async ({ userId, params: { sessionId } }) => {
    try {
      const checkout = await loadChatCheckout(userId, sessionId);
      if (!checkout) return NextResponse.json({ branches: [] });
      const branches = await readBranches(userId, checkout.path);
      return NextResponse.json({ branches });
    } catch (err) {
      if (err instanceof GitError) {
        return NextResponse.json({ error: err.message }, { status: 502 });
      }
      console.error(`Failed to list branches for chat ${sessionId}:`, err);
      return NextResponse.json({ error: "Could not list the branches" }, { status: 500 });
    }
  },
);
