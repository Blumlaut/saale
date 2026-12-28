import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { assertRepoRelativePath, loadSessionDiff } from "@/lib/coder/changes";
import { GitError } from "@/lib/coder/git";

/**
 * GET /api/coder/sessions/:id/diff?path=&staged=
 *
 * One file's unified diff. The path is repo-relative and re-checked here, so a
 * crafted path cannot walk out of the worktree.
 */
export const GET = withChatSessionAccess<{ sessionId: string }>(
  async ({ request, userId, params: { sessionId } }) => {
    const params = request.nextUrl.searchParams;
    const rawPath = params.get("path");

    if (!rawPath) return NextResponse.json({ error: "path is required" }, { status: 400 });

    let path: string;
    try {
      path = assertRepoRelativePath(rawPath);
    } catch (err) {
      console.error(`Rejected coder diff path "${rawPath}":`, err);
      return NextResponse.json({ error: "Invalid path" }, { status: 400 });
    }

    try {
      const diff = await loadSessionDiff(userId, sessionId, {
        path,
        staged: params.get("staged") === "1",
      });
      if (diff === null) {
        return NextResponse.json({ error: "No worktree for this chat" }, { status: 404 });
      }
      return NextResponse.json({ diff });
    } catch (err) {
      if (err instanceof GitError) {
        return NextResponse.json({ error: err.message }, { status: 502 });
      }
      console.error(`Failed to read coder diff for ${sessionId}:`, err);
      return NextResponse.json({ error: "Could not read the diff" }, { status: 500 });
    }
  },
);
