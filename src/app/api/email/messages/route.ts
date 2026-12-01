import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { listTrashFolders, roleFolders } from "@/lib/email/mailboxes";
import { searchUserMail } from "@/lib/search/sources";

/** A query-string date, or undefined when it is missing or unparseable. */
function searchDate(value: string | null): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * GET /api/email/messages. List emails across user's accounts
 * Query params: accountId, mailbox, folder, unread, starred, since, until, limit, offset, search, tag
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const url = new URL(request.url);
  const accountId = url.searchParams.get("accountId") ?? undefined;
  const folder = url.searchParams.get("folder") ?? undefined;
  const mailbox = url.searchParams.get("mailbox");
  const unread = url.searchParams.get("unread");
  const starred = url.searchParams.get("starred");
  const since = url.searchParams.get("since");
  const until = url.searchParams.get("until");
  const limit = parseInt(url.searchParams.get("limit") ?? "20", 10);
  const offset = parseInt(url.searchParams.get("offset") ?? "0", 10);
  const search = url.searchParams.get("search") ?? "";
  const tag = url.searchParams.get("tag") ?? undefined;

  // A mailbox names one folder per account, and each server names it its own way.
  let folderPaths: Array<{ accountId: string; path: string }> | undefined;
  if (mailbox) {
    const resolved = await roleFolders(authResult.user.id, {
      mailbox,
      ...(accountId ? { accountId } : {}),
    });
    if (!resolved) {
      return NextResponse.json({ error: `Unknown mailbox: ${mailbox}` }, { status: 400 });
    }
    if (resolved.length === 0) return NextResponse.json({ messages: [], hasMore: false });
    folderPaths = resolved;
  }

  // The "all" view leaves out each account's trash, which only IMAP knows.
  const excludeFolders =
    folder || folderPaths ? undefined : await listTrashFolders(authResult.user.id, accountId);

  // One past the page says another one follows, where a count would scan the
  // whole mailbox on every scroll.
  const rows = await searchUserMail(authResult.user.id, search, {
    filters: {
      accountId,
      folder,
      folderPaths: folderPaths?.map((target) => ({
        accountId: target.accountId,
        folder: target.path,
      })),
      excludeFolders,
      unread: unread === "true" ? true : unread === "false" ? false : undefined,
      starred: starred === "true" ? true : starred === "false" ? false : undefined,
      since: searchDate(since),
      until: searchDate(until),
      tag,
    },
    limit: limit + 1,
    offset,
  });

  const hasMore = rows.length > limit;
  const messages = hasMore ? rows.slice(0, limit) : rows;

  return NextResponse.json({
    messages: messages.map((m) => ({
      id: m.id,
      uid: m.uid,
      fromName: m.fromName,
      fromEmail: m.fromEmail,
      to: m.to,
      subject: m.subject,
      date: m.date.toISOString(),
      bodyPreview: m.bodyPreview,
      isRead: m.isRead,
      isStarred: m.isStarred,
      folder: m.folder,
      tags: m.tags,
      accountId: m.accountId,
    })),
    hasMore,
  });
}
