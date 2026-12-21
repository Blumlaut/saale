/**
 * The two windows that move chats on their own.
 *
 * Auto-archive takes chats nobody has said anything in for a while; retention
 * deletes the ones that have sat in the archive past the account's window. Both
 * run from the worker as one pass over every account.
 *
 * Neither forces anything. A project chat whose checkout holds work that exists
 * nowhere else is refused by the same rule a delete follows, so it stays where
 * it is until someone deals with it.
 */

import { prisma } from "@/lib/db";
import { getActiveSessions } from "@/lib/redis";
import { CoderCleanupError } from "@/lib/coder/worktree-removal";
import { DEFAULT_AUTO_ARCHIVE_DAYS, resolveRetentionDays } from "./archive-settings";
import { readInstanceRetentionDays } from "./archive-window";
import { archiveChat, idleChatWhere } from "./archive";
import { deleteChatSession } from "./delete-session";

/** What one pass over every account did. */
export interface ArchiveSweep {
  archived: number;
  /** Chats left in the list: busy, or refused by git. */
  kept: number;
  purged: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Archive the chats of every account that asked for it.
 *
 * A chat with a run in flight is left alone: `lastActivityAt` gives way before a
 * long turn does, and archiving a chat mid-answer would take its checkout from
 * under the agent.
 */
async function archiveIdleChats(): Promise<{ archived: number; kept: number }> {
  // Every account, including the ones with no settings row: an account that
  // never opened the settings page still gets the default window.
  const accounts = await prisma.user.findMany({
    select: { id: true, settings: { select: { autoArchiveDays: true } } },
  });

  let archived = 0;
  let kept = 0;

  for (const account of accounts) {
    const days = account.settings?.autoArchiveDays ?? DEFAULT_AUTO_ARCHIVE_DAYS;
    if (days <= 0) continue;

    const cutoff = new Date(Date.now() - days * MS_PER_DAY);
    const idle = await prisma.chatSession.findMany({
      where: idleChatWhere(account.id, cutoff),
      select: { id: true },
    });
    if (idle.length === 0) continue;

    const generating = await getActiveSessions(account.id);
    for (const chat of idle) {
      if (generating.has(chat.id)) {
        kept += 1;
        continue;
      }
      try {
        if (await archiveChat(account.id, chat.id, false, { idleBefore: cutoff })) archived += 1;
        else kept += 1;
      } catch (err) {
        if (!(err instanceof CoderCleanupError)) {
          console.error(`[chat archive] Could not archive chat ${chat.id}, keeping it:`, err);
        }
        kept += 1;
      }
    }
  }

  return { archived, kept };
}

/**
 * Delete the archived chats that have been away longer than their account keeps
 * them. An account with no window keeps every one of them.
 */
async function purgeArchivedChats(): Promise<number> {
  // Every account, because an account with no window of its own follows the
  // instance's.
  const [accounts, instance] = await Promise.all([
    prisma.user.findMany({
      select: { id: true, settings: { select: { archivedRetentionDays: true } } },
    }),
    readInstanceRetentionDays(),
  ]);
  let purged = 0;

  for (const account of accounts) {
    const days = resolveRetentionDays(account.settings?.archivedRetentionDays ?? 0, instance);
    if (days <= 0) continue;

    const cutoff = new Date(Date.now() - days * MS_PER_DAY);
    const expired = await prisma.chatSession.findMany({
      where: { userId: account.id, archivedAt: { lt: cutoff } },
      select: { id: true },
    });
    if (expired.length === 0) continue;

    const generating = await getActiveSessions(account.id);
    for (const chat of expired) {
      if (generating.has(chat.id)) continue;
      // Claim the row while it is still archived: an unarchive that landed
      // since the listing wins instead of losing the chat mid-delete.
      const claimed = await prisma.chatSession.updateMany({
        where: {
          id: chat.id,
          userId: account.id,
          archivedAt: { lt: cutoff },
          deletingAt: null,
        },
        data: { deletingAt: new Date(), deletingForce: false },
      });
      if (claimed.count === 0) continue;
      try {
        await deleteChatSession(account.id, chat.id);
        purged += 1;
      } catch (err) {
        await prisma.chatSession
          .updateMany({
            where: { id: chat.id, userId: account.id, deletingAt: { not: null } },
            data: { deletingAt: null, deletingForce: false },
          })
          .catch((clearErr: unknown) => {
            console.error(
              `[chat archive] Could not unmark chat ${chat.id} after a failed purge:`,
              clearErr,
            );
          });
        if (!(err instanceof CoderCleanupError)) {
          console.error(`[chat archive] Could not delete chat ${chat.id}, keeping it:`, err);
        }
      }
    }
  }

  return purged;
}

/** One pass over every account: archive what went quiet, delete what has expired. */
export async function sweepChatArchive(): Promise<ArchiveSweep> {
  const { archived, kept } = await archiveIdleChats();
  const purged = await purgeArchivedChats();
  return { archived, kept, purged };
}
