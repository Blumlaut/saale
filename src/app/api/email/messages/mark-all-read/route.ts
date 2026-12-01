import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MAIL_ROLES } from "@/lib/email/mailbox-tree";
import { resolveRolePaths } from "@/lib/email/mailboxes";
import { syncMessageFlags } from "@/lib/email/imap";

/** How many read flags a single click pushes back to the server. */
const MAX_FLAG_PUSH = 100;

/**
 * PATCH /api/email/messages/mark-all-read. Mark every unread message of a
 * mailbox read.
 *
 * Query params: accountId, folder (with accountId), or mailbox=<role> for that
 * role across the accounts in scope, plus tag.
 */
export async function PATCH(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const userId = authResult.user.id;
  const params = new URL(request.url).searchParams;
  const accountId = params.get("accountId") ?? undefined;
  const folder = params.get("folder") ?? undefined;
  const mailboxParam = params.get("mailbox") ?? "inbox";
  const mailbox = MAIL_ROLES.find((role) => role === mailboxParam);
  if (!mailbox) {
    return NextResponse.json({ error: `Unknown mailbox: ${mailboxParam}` }, { status: 400 });
  }
  const tag = params.get("tag") ?? undefined;

  // An exact folder needs the account it belongs to; a role is resolved on
  // every account in scope.
  const scope =
    folder && accountId
      ? [{ accountId, path: folder }]
      : await resolveRolePaths(userId, { accountId, role: mailbox });
  if (scope.length === 0) return NextResponse.json({ updated: 0 });

  const where = {
    account: { userId },
    isRead: false,
    ...(accountId ? { accountId } : {}),
    ...(tag ? { tags: { has: tag } } : {}),
    OR: scope.map((target) => ({ accountId: target.accountId, folder: target.path })),
  };

  // The rows that are about to change, so the server learns about the newest
  // of them. A whole mailbox at once would be thousands of IMAP commands.
  const pending = await prisma.emailMessage.findMany({
    where,
    orderBy: { date: "desc" },
    take: MAX_FLAG_PUSH,
    select: { accountId: true, folder: true, uid: true },
  });

  const { count } = await prisma.emailMessage.updateMany({ where, data: { isRead: true } });

  // Fire-and-forget: the local rows are read either way, and the remaining
  // flags follow with the next sync.
  void pushReadFlags(pending);

  return NextResponse.json({ updated: count });
}

/** Tell the server which messages the user has now seen. */
async function pushReadFlags(
  messages: Array<{ accountId: string; folder: string; uid: string }>,
): Promise<void> {
  for (const message of messages) {
    try {
      await syncMessageFlags(message.accountId, message.folder, message.uid, { isRead: true });
    } catch (err) {
      console.error(
        `Failed to push the read flag for UID ${message.uid} in ${message.folder}:`,
        err,
      );
      return;
    }
  }
}
