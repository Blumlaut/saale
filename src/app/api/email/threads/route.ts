import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { listTrashFolders, resolveRolePaths, roleFolders } from "@/lib/email/mailboxes";
import { listMailThreads, type MailFolderTarget } from "@/lib/email/threads";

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

/** The folders a saved draft can sit in, which is what marks a thread as one. */
function draftsFoldersFor(userId: string, accountId?: string): Promise<MailFolderTarget[]> {
  return resolveRolePaths(userId, { role: "drafts", ...(accountId ? { accountId } : {}) });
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

  let folderPaths: MailFolderTarget[] | undefined;
  if (mailbox) {
    const resolved = await roleFolders(userId, {
      mailbox,
      ...(accountId ? { accountId } : {}),
    });
    if (!resolved) {
      return NextResponse.json({ error: `Unknown mailbox: ${mailbox}` }, { status: 400 });
    }
    folderPaths = resolved;
  } else if (folder) {
    if (!accountId) {
      return NextResponse.json({ error: "A folder needs its accountId" }, { status: 400 });
    }
    folderPaths = [{ accountId, path: folder }];
  }

  try {
    // The "all" view leaves out each account's trash, which only IMAP knows.
    const [excludeFolders, draftsFolders] = await Promise.all([
      folderPaths ? Promise.resolve(undefined) : listTrashFolders(userId, accountId),
      mailbox === "drafts" && folderPaths
        ? Promise.resolve(folderPaths)
        : draftsFoldersFor(userId, accountId),
    ]);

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
