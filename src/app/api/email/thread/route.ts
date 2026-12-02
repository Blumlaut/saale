import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { MailScopeError, mailScopeFor } from "@/lib/email/mailboxes";
import { loadMailThread } from "@/lib/email/threads";

/**
 * GET /api/email/thread. Every message of one conversation, oldest first.
 * Query params: key, accountId, mailbox, folder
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
  const mailbox = url.searchParams.get("mailbox");
  const folder = url.searchParams.get("folder");

  try {
    // The conversation is read out of the folders the list it was opened from
    // names, so a mailbox never shows another folder's mail.
    const scope = await mailScopeFor(authResult.user.id, { mailbox, folder, accountId });
    const messages = await loadMailThread(authResult.user.id, {
      key,
      draftsFolders: scope.draftsFolders,
      excludeFolders: scope.excludeFolders,
      ...(accountId ? { accountId } : {}),
      ...(scope.folderPaths ? { folderPaths: scope.folderPaths } : {}),
    });
    if (messages.length === 0) {
      return NextResponse.json({ error: "Thread not found" }, { status: 404 });
    }
    return NextResponse.json({ messages });
  } catch (err) {
    if (err instanceof MailScopeError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[email-thread] Failed to read the thread:", err);
    return NextResponse.json({ error: "Failed to read the thread" }, { status: 500 });
  }
}
