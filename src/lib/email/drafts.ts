import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { composeMessage } from "@/lib/email/compose";
import { sendMailForAccount } from "@/lib/email/send-mail";
import { appendToFolder, deleteMessage } from "@/lib/email/imap";
import { replyHeadersFor } from "@/lib/email/threading";
import { learnContactsFromSend } from "@/lib/contacts/contacts";

import { sanitizePostgresString, splitEmailAddresses } from "@/lib/email/utils";
import type { MailDraft, MailDraftInput } from "@/types/mail";

/** How much of a draft's body the list snippet holds. */
const BODY_PREVIEW_CHARS = 500;

/**
 * UID our row carries when the server named none.
 *
 * A server without UIDPLUS answers an APPEND without a UID, and the column needs
 * one. The next sync lists the folder and swaps this row for the copy the server
 * reports, which carries the real UID.
 */
export const PENDING_UID_PREFIX = "draft:";

/** A UID IMAP can address. Anything else is one of our own placeholders. */
const SERVER_UID_PATTERN = /^\d+$/;

/** The account a draft names is not the caller's, or does not exist. */
export class DraftAccountNotFoundError extends Error {
  constructor(accountId: string) {
    super(`Email account ${accountId} not found`);
    this.name = "DraftAccountNotFoundError";
  }
}

/** A draft nobody can send: it names no recipient. */
export class DraftNotSendableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftNotSendableError";
  }
}

/** The draft a save wants to replace is not one of the caller's. */
export class DraftNotFoundError extends Error {
  constructor(draftId: string) {
    super(`Draft ${draftId} not found`);
    this.name = "DraftNotFoundError";
  }
}

/** The rows of one draft, as the composer wants them. */
function draftFromRow(row: {
  id: string;
  accountId: string;
  to: string;
  cc: string | null;
  subject: string;
  bodyText: string | null;
  bodyPreview: string | null;
  draftMeta: Prisma.JsonValue;
}): MailDraft {
  const meta = draftMetaFrom(row.draftMeta);
  return {
    id: row.id,
    accountId: row.accountId,
    to: splitEmailAddresses(row.to),
    cc: splitEmailAddresses(row.cc ?? ""),
    bcc: meta.bcc,
    subject: row.subject,
    body: row.bodyText ?? row.bodyPreview ?? "",
    inReplyTo: meta.inReplyTo,
  };
}

/** What a saved draft left in the composer that the envelope columns cannot hold. */
interface DraftMeta {
  bcc: string[];
  /** The row id of the message the draft answers, as the composer sent it. */
  inReplyTo: string | null;
}

/** Read `draftMeta` back, answering empty fields for a row that holds none. */
function draftMetaFrom(stored: Prisma.JsonValue): DraftMeta {
  const meta = (
    typeof stored === "object" && stored !== null && !Array.isArray(stored) ? stored : {}
  ) as Record<string, unknown>;
  return {
    bcc: Array.isArray(meta.bcc)
      ? meta.bcc.filter((entry): entry is string => typeof entry === "string")
      : [],
    inReplyTo: typeof meta.inReplyTo === "string" ? meta.inReplyTo : null,
  };
}

/** Whether the row points at a copy the server can be asked about. */
function isServerUid(uid: string): boolean {
  return SERVER_UID_PATTERN.test(uid);
}

/**
 * Save a draft into the account's Drafts folder on the server, and keep a row
 * for it so the composer can reopen what the user typed.
 *
 * Replacing a draft (a save with an id) removes the copy it replaces: a second
 * copy left in Drafts is what a mail client, and the user, sees as the saved
 * draft. A save that never reached the server throws, because the alternative
 * is a row promising mail the server does not have.
 */
export async function saveDraft({
  userId,
  input,
}: {
  userId: string;
  input: MailDraftInput;
}): Promise<{ id: string; folder: string; subject: string }> {
  const account = await prisma.emailAccount.findFirst({
    where: { id: input.accountId, userId },
    select: { id: true, email: true },
  });
  if (!account) throw new DraftAccountNotFoundError(input.accountId);

  const to = input.to;
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];

  // A draft that answers a message keeps the thread's ids, or the sent reply
  // lands as a new conversation.
  const thread = input.inReplyTo
    ? await replyHeadersFor({ userId, messageId: input.inReplyTo })
    : null;

  const composed = await composeMessage(
    {
      from: account.email,
      to,
      cc,
      bcc,
      subject: input.subject,
      body: input.body,
      ...(thread ? { inReplyTo: thread.inReplyTo, references: thread.references } : {}),
    },
    { keepBcc: true },
  );

  const existing = input.id
    ? await prisma.emailMessage.findFirst({
        where: { id: input.id, accountId: account.id, account: { userId } },
        select: { id: true, accountId: true, folder: true, uid: true },
      })
    : null;
  // A save that names a draft has to find it: the id comes from the caller, and
  // an id that matched nothing is either gone or somebody else's.
  if (input.id && !existing) throw new DraftNotFoundError(input.id);

  // The copy is written before the one it replaces is dropped, so a server that
  // refuses the new copy leaves the old draft where the user can still read it.
  const appended = await appendToFolder({
    accountId: account.id,
    raw: composed.raw,
    date: composed.date,
    specialUse: "\\Drafts",
    flags: ["\\Draft"],
  });

  if (existing) {
    if (isServerUid(existing.uid)) {
      try {
        await deleteMessage(existing.accountId, existing.folder, existing.uid);
      } catch (err) {
        console.warn(
          `[email-drafts] Could not remove the copy draft ${existing.id} replaces (UID ${existing.uid} in ${existing.folder}):`,
          err,
        );
      }
    } else {
      console.warn(
        `[email-drafts] Draft ${existing.id} has no server UID, so the copy it replaces stays in ${existing.folder}`,
      );
    }
  }

  const id = existing?.id ?? randomUUID();
  const row = {
    accountId: account.id,
    folder: appended.folder,
    uid: appended.uid ?? `${PENDING_UID_PREFIX}${id}`,
    fromName: null,
    fromEmail: account.email,
    to: sanitizePostgresString(to.join(", ")) ?? "",
    cc: sanitizePostgresString(cc.join(", ")),
    subject: sanitizePostgresString(input.subject) ?? "",
    date: composed.date,
    bodyText: sanitizePostgresString(input.body),
    bodyPreview: sanitizePostgresString(input.body.slice(0, BODY_PREVIEW_CHARS)),
    messageId: composed.messageId,
    references: thread?.references ?? null,
    isRead: true,
    isDraft: true,
  };
  const draftMeta: Prisma.InputJsonValue = {
    bcc,
    inReplyTo: input.inReplyTo ?? null,
  };

  const saved = await prisma.emailMessage.upsert({
    where: { id },
    create: { id, ...row, draftMeta },
    update: { ...row, draftMeta },
    select: { id: true, folder: true, subject: true },
  });

  return { id: saved.id, folder: saved.folder, subject: saved.subject };
}

/**
 * Open a saved draft in the composer.
 *
 * The row holds everything the composer needs, so reopening a draft costs no
 * IMAP round trip. Returns null for a draft that is not the caller's.
 */
export async function readDraft({
  userId,
  draftId,
}: {
  userId: string;
  draftId: string;
}): Promise<MailDraft | null> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: draftId, account: { userId } },
    select: {
      id: true,
      accountId: true,
      to: true,
      cc: true,
      subject: true,
      bodyText: true,
      bodyPreview: true,
      draftMeta: true,
    },
  });
  return row ? draftFromRow(row) : null;
}

/**
 * Throw a draft away, on the server and here.
 *
 * A copy the server no longer has is worth a log line, not a failed delete: the
 * user asked for the draft to be gone, and the row is what kept it.
 */
export async function deleteDraft({
  userId,
  draftId,
}: {
  userId: string;
  draftId: string;
}): Promise<{ deleted: boolean }> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: draftId, account: { userId } },
    select: { id: true, accountId: true, folder: true, uid: true },
  });
  if (!row) return { deleted: false };

  if (isServerUid(row.uid)) {
    try {
      await deleteMessage(row.accountId, row.folder, row.uid);
    } catch (err) {
      console.warn(
        `[email-drafts] Could not remove draft ${row.id} from ${row.folder} (UID ${row.uid}):`,
        err,
      );
    }
  }

  await prisma.emailMessage.delete({ where: { id: row.id, accountId: row.accountId } });
  return { deleted: true };
}

/**
 * Send a saved draft as it stands, then clear it from Drafts.
 *
 * Opening the composer to send would be a second way to do the same thing, so
 * the draft itself is what goes out: the recipients, subject and body the row
 * holds, with the headers of the mail it answers. Returns null for a draft that
 * is not the caller's.
 */
export async function sendDraft({
  userId,
  draftId,
}: {
  userId: string;
  draftId: string;
}): Promise<{ sent: true; sentFolder: string | null } | null> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: draftId, account: { userId } },
    select: {
      id: true,
      accountId: true,
      to: true,
      cc: true,
      subject: true,
      bodyText: true,
      bodyPreview: true,
      draftMeta: true,
      account: {
        select: {
          id: true,
          email: true,
          smtpHost: true,
          smtpPort: true,
          smtpSecure: true,
          encryptedPassword: true,
        },
      },
    },
  });
  if (!row) return null;

  const draft = draftFromRow(row);
  if (draft.to.length === 0) {
    throw new DraftNotSendableError("This draft names nobody to send it to");
  }

  const thread = draft.inReplyTo
    ? await replyHeadersFor({ userId, messageId: draft.inReplyTo })
    : null;

  const result = await sendMailForAccount({
    account: row.account,
    password: decrypt(row.account.encryptedPassword),
    to: draft.to,
    subject: draft.subject,
    body: draft.body,
    ...(draft.cc.length > 0 ? { cc: draft.cc } : {}),
    ...(draft.bcc.length > 0 ? { bcc: draft.bcc } : {}),
    ...(thread ?? {}),
  });

  await deleteDraft({ userId, draftId });
  // The book grows from what was sent, as it does for the composer.
  learnContactsFromSend(userId, draft.to, draft.cc).catch((err: unknown) => {
    console.error("[email-drafts] Failed to learn contacts from a sent draft:", err);
  });
  return { sent: true, sentFolder: result.sentFolder };
}
