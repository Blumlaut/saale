import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { GitError } from "@/lib/coder/git";
import {
  loadCommitDiff,
  loadCommitDiffFile,
  type CommitDiffFileContent,
} from "@/lib/coder/commit-diff";

/**
 * GET /api/coder/sessions/:id/commit-diff?sha=[&path=]
 *
 * A commit's changes for the Diff tab. Without a path it lists the commit's
 * files; with one it answers that path's two sides, for the diff editor. The
 * sha and the path are both re-checked against the repo, so a crafted one
 * cannot read a blob the commit never touched.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  async ({ request, userId, params: { sessionId } }) => {
    const params = request.nextUrl.searchParams;
    const sha = params.get("sha");

    if (!sha) return NextResponse.json({ error: "sha is required" }, { status: 400 });

    try {
      if (params.has("path")) {
        const result = await loadCommitDiffFile(userId, sessionId, sha, params.get("path") ?? "");
        if (result === null) {
          return NextResponse.json({ error: "No worktree for this chat" }, { status: 404 });
        }
        if ("error" in result) {
          return NextResponse.json({ error: result.error }, { status: result.status });
        }
        const body: CommitDiffFileContent = result;
        return NextResponse.json(body);
      }

      const files = await loadCommitDiff(userId, sessionId, sha);
      if (files === null) {
        return NextResponse.json(
          { error: "No worktree for this chat, or no such commit" },
          { status: 404 },
        );
      }
      return NextResponse.json({ files });
    } catch (err) {
      if (err instanceof GitError) {
        return NextResponse.json({ error: err.message }, { status: 502 });
      }
      console.error(`Failed to read commit diff for ${sessionId}:`, err);
      return NextResponse.json({ error: "Could not read the commit diff" }, { status: 500 });
    }
  },
);
