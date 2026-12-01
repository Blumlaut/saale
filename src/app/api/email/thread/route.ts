import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { resolveRolePaths } from "@/lib/email/mailboxes";
import { loadMailThread } from "@/lib/email/threads";

/**
 * GET /api/email/thread. Every message of one conversation, oldest first.
 * Query params: key, accountId, folder
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  if (!key) {
    return NextResponse.json({ error: "A thread key is required" }, { status: 400 });
  }
  const accountId = url.searchParams.get("accountId") ?? undefined;
  const folder = url.searchParams.get("folder");
  if (folder && !accountId) {
    return NextResponse.json({ error: "A folder needs its accountId" }, { status: 400 });
  }

  try {
    const draftsFolders = await resolveRolePaths(authResult.user.id, {
      role: "drafts",
      ...(accountId ? { accountId } : {}),
    });
    const messages = await loadMailThread(authResult.user.id, {
      key,
      draftsFolders,
      ...(accountId ? { accountId } : {}),
      ...(folder && accountId ? { folderPaths: [{ accountId, path: folder }] } : {}),
    });
    if (messages.length === 0) {
      return NextResponse.json({ error: "Thread not found" }, { status: 404 });
    }
    return NextResponse.json({ messages });
  } catch (err) {
    console.error("[email-thread] Failed to read the thread:", err);
    return NextResponse.json({ error: "Failed to read the thread" }, { status: 500 });
  }
}
