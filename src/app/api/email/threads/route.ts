import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { MailScopeError, mailScopeFor } from "@/lib/email/mailboxes";
import { listMailThreads } from "@/lib/email/threads";

/** One page of the thread list. */
const DEFAULT_LIMIT = 30;

function count(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function flag(value: string | null): boolean | undefined {
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

/**
 * GET /api/email/threads. One page of conversations.
 * Query params: accountId, mailbox, folder, search, tag, unread, starred, limit, offset
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;
  const userId = authResult.user.id;

  const url = new URL(request.url);
  const accountId = url.searchParams.get("accountId") ?? undefined;
  const mailbox = url.searchParams.get("mailbox");
  const folder = url.searchParams.get("folder");
  const unread = flag(url.searchParams.get("unread"));
  const starred = flag(url.searchParams.get("starred"));
  const tag = url.searchParams.get("tag") ?? undefined;

  let scope;
  try {
    scope = await mailScopeFor(userId, { mailbox, folder, accountId });
  } catch (err) {
    if (err instanceof MailScopeError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }

  try {
    const { folderPaths, excludeFolders, draftsFolders } = scope;
    const page = await listMailThreads(userId, {
      ...(folderPaths ? { folderPaths } : {}),
      ...(excludeFolders ? { excludeFolders } : {}),
      ...(accountId ? { accountId } : {}),
      draftsFolders,
      search: url.searchParams.get("search") ?? "",
      ...(tag ? { tag } : {}),
      ...(unread !== undefined ? { unread } : {}),
      ...(starred !== undefined ? { starred } : {}),
      limit: Math.max(count(url.searchParams.get("limit"), DEFAULT_LIMIT), 1),
      offset: count(url.searchParams.get("offset"), 0),
    });

    return NextResponse.json(page);
  } catch (err) {
    console.error("[email-threads] Failed to list the threads:", err);
    return NextResponse.json({ error: "Failed to list the threads" }, { status: 500 });
  }
}
