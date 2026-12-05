import { ImapFlow } from "imapflow";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { simpleParser, type ParsedMail } from "mailparser";
import { discoverFolders, resolveSpecialFolder } from "@/lib/email/folders";
import { storedBodyHtml } from "@/lib/email/sanitize-html";
import { addressListToString, sanitizePostgresString } from "@/lib/email/utils";
import { readHeaderList, type RawHeader } from "@/lib/email/header";
import { emailBodyText } from "@/lib/email/body-text";
import {
  collectMailAttachments,
  deleteMessagesWithAttachments,
  mailAttachmentsFrom,
  attachmentsJson,
  type MailAttachmentMeta,
  type ParsedAttachment,
} from "@/lib/email/attachments";

/**
 * IMAP flag constants mapped to our local fields.
 */
const FLAG_SEEN = "\\Seen";
const FLAG_FLAGGED = "\\Flagged";

/**
 * Connect to an IMAP server for an email account.
 * Returns an ImapFlow instance. caller is responsible for logout().
 */
export async function connectImap(accountId: string): Promise<{
  mailbox: ImapFlow;
  email: string;
  /** Special-use folder mapping cached by the last sync. */
  specialFolders: Prisma.JsonValue | null;
}> {
  const account = await prisma.emailAccount.findUnique({
    where: { id: accountId },
  });

  if (!account) {
    throw new Error(`Email account ${accountId} not found`);
  }

  const password = decrypt(account.encryptedPassword);

  const mailbox = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure,
    auth: {
      user: account.email,
      pass: password,
    },
  });

  await mailbox.connect();
  return { mailbox, email: account.email, specialFolders: account.specialFolders };
}

/**
 * Convert a UID (stored as string in DB) to a number for imapflow.
 */
function toUid(value: string | number): number {
  return typeof value === "string" ? Number(value) : value;
}

/**
 * Set IMAP flags on a message.
 *
 * @param accountId - The email account ID
 * @param folder - The folder containing the message
 * @param uid - The IMAP UID of the message
 * @param isRead - Whether to set/remove \Seen
 * @param isStarred - Whether to set/remove \Flagged
 *
 * Best-effort: does not throw if the server is unreachable.
 */
export async function syncMessageFlags(
  accountId: string,
  folder: string,
  uid: string | number,
  options: { isRead?: boolean; isStarred?: boolean },
): Promise<void> {
  const { mailbox } = await connectImap(accountId);
  const numericUid = toUid(uid);

  try {
    await mailbox.mailboxOpen(folder);

    const flagsToSet: string[] = [];
    const flagsToRemove: string[] = [];

    if (options.isRead !== undefined) {
      if (options.isRead) {
        flagsToSet.push(FLAG_SEEN);
      } else {
        flagsToRemove.push(FLAG_SEEN);
      }
    }

    if (options.isStarred !== undefined) {
      if (options.isStarred) {
        flagsToSet.push(FLAG_FLAGGED);
      } else {
        flagsToRemove.push(FLAG_FLAGGED);
      }
    }

    if (flagsToSet.length > 0) {
      await mailbox.messageFlagsAdd([numericUid], flagsToSet, { uid: true });
    }

    if (flagsToRemove.length > 0) {
      await mailbox.messageFlagsRemove([numericUid], flagsToRemove, { uid: true });
    }
  } catch {
    // Best-effort: log but don't fail the operation
    console.warn(`[imap] Failed to sync flags for UID ${uid} in ${folder} (account ${accountId})`);
  } finally {
    try {
      await mailbox.mailboxClose();
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to close the IMAP client:", err);
    }
  }
}

/**
 * The special-use folders a message can be appended to.
 *
 * A sent copy goes to \Sent, a draft the user has not sent yet to \Drafts.
 */
export type AppendTarget = "\\Sent" | "\\Drafts";

/**
 * Append a message to one of the account's special-use folders.
 *
 * Submitting over SMTP only delivers a message: unlike Gmail and Outlook, an
 * ordinary Dovecot/Postfix account keeps no copy of it, so the client has to
 * append one. The copy carries the Message-ID of the message it was rendered
 * from, so a server that does save its own copy (or a mail client that later
 * syncs) recognises the two as the same mail.
 *
 * Throws when the folder cannot be resolved or the server refuses the append:
 * the caller decides whether that should reach the user.
 */
export async function appendToFolder(params: {
  accountId: string;
  raw: Buffer;
  date: Date;
  specialUse: AppendTarget;
  /** IMAP flags the appended copy lands with. */
  flags: string[];
}): Promise<{ folder: string; uid: string | null }> {
  const { mailbox, specialFolders } = await connectImap(params.accountId);

  const appendTo = async (folder: string) => {
    const result = await mailbox.append(folder, params.raw, params.flags, params.date);
    // A falsy result means imapflow skipped the command; reporting that as
    // filed would be the silent loss this copy exists to prevent.
    if (!result) {
      throw new Error(`Server did not store the copy in ${folder}`);
    }
    return { folder: result.destination ?? folder, uid: result.uid ? String(result.uid) : null };
  };

  try {
    const folder = await resolveSpecialFolder(mailbox, specialFolders, params.specialUse);
    if (!folder) {
      throw new Error(`No ${params.specialUse.replace("\\", "")} folder found on the mail server`);
    }

    try {
      return await appendTo(folder);
    } catch (err) {
      // A cached mapping goes stale when the folder is renamed server-side;
      // re-listing is cheap next to losing the copy.
      const relisted = await discoverFolders(mailbox).then(
        ({ special }) => special[params.specialUse],
      );
      if (!relisted || relisted === folder) throw err;

      console.warn(
        `[imap] Retrying copy for account ${params.accountId} in renamed folder ${relisted}`,
      );
      return await appendTo(relisted);
    }
  } finally {
    try {
      await mailbox.logout();
    } catch (err) {
      console.error(`[imap] Failed to close connection for account ${params.accountId}:`, err);
    }
  }
}

/**
 * Run one operation on an account's IMAP session, then drop the connection.
 *
 * Every operation opens a session, runs a command or two, and has to close it
 * whether or not it worked.
 */
async function withMailbox<T>(
  accountId: string,
  run: (session: { mailbox: ImapFlow; specialFolders: Prisma.JsonValue | null }) => Promise<T>,
): Promise<T> {
  const session = await connectImap(accountId);
  try {
    return await run(session);
  } finally {
    try {
      await session.mailbox.logout();
    } catch (err) {
      console.error(`[imap] Failed to close connection for account ${accountId}:`, err);
    }
  }
}

/** The account a folder change belongs to, and the user it must belong to. */
interface AccountOwner {
  accountId: string;
  userId: string;
}

/** What an account row says about its mailboxes, while a folder change edits it. */
interface FolderFacts {
  folders: string[];
  special: Record<string, string | null>;
}

async function readFolderFacts(factsOf: AccountOwner): Promise<FolderFacts> {
  const account = await prisma.emailAccount.findFirst({
    where: { id: factsOf.accountId, userId: factsOf.userId },
    select: { cachedFolders: true, specialFolders: true },
  });
  return {
    folders: Array.isArray(account?.cachedFolders) ? (account.cachedFolders as string[]) : [],
    special: (account?.specialFolders as Record<string, string | null> | null) ?? {},
  };
}

async function writeFolderFacts(factsOf: AccountOwner, facts: FolderFacts): Promise<void> {
  await prisma.emailAccount.update({
    where: { id: factsOf.accountId, userId: factsOf.userId },
    data: {
      cachedFolders: facts.folders as Prisma.InputJsonValue,
      specialFolders: facts.special as Prisma.InputJsonValue,
    },
  });
}

/**
 * Create a folder on the server and list it on the account row.
 *
 * The cached list is what mail_folders and a folder reference resolve against,
 * so a folder the agent just made is usable without waiting for a sync.
 */
export async function createMailFolder(
  params: AccountOwner & { path: string },
): Promise<{ path: string; created: boolean }> {
  return withMailbox(params.accountId, async ({ mailbox }) => {
    const result = await mailbox.mailboxCreate(params.path);
    const facts = await readFolderFacts(params);
    if (!facts.folders.includes(result.path)) {
      await writeFolderFacts(params, { ...facts, folders: [...facts.folders, result.path] });
    }
    return { path: result.path, created: result.created };
  });
}

/** Rename a folder, and move the synced rows and the mappings with it. */
export async function renameMailFolder(
  params: AccountOwner & { from: string; to: string },
): Promise<{ from: string; to: string; messages: number }> {
  return withMailbox(params.accountId, async ({ mailbox }) => {
    const result = await mailbox.mailboxRename(params.from, params.to);

    const facts = await readFolderFacts(params);
    await writeFolderFacts(params, {
      folders: facts.folders.map((folder) => (folder === result.path ? result.newPath : folder)),
      special: Object.fromEntries(
        Object.entries(facts.special).map(([attr, path]) => [
          attr,
          path === result.path ? result.newPath : path,
        ]),
      ),
    });

    const { count } = await prisma.emailMessage.updateMany({
      where: { accountId: params.accountId, folder: result.path },
      data: { folder: result.newPath },
    });

    return { from: result.path, to: result.newPath, messages: count };
  });
}

/** Delete a folder on the server along with every message it holds. */
export async function deleteMailFolder(
  params: AccountOwner & { path: string },
): Promise<{ path: string; messages: number }> {
  return withMailbox(params.accountId, async ({ mailbox }) => {
    await mailbox.mailboxDelete(params.path);

    const facts = await readFolderFacts(params);
    await writeFolderFacts(params, {
      folders: facts.folders.filter((folder) => folder !== params.path),
      // A special-use mapping that pointed here has nowhere to point now.
      special: Object.fromEntries(
        Object.entries(facts.special).map(([attr, path]) => [
          attr,
          path === params.path ? null : path,
        ]),
      ),
    });

    const count = await deleteMessagesWithAttachments({
      where: { accountId: params.accountId, folder: params.path },
    });

    return { path: params.path, messages: count };
  });
}

/**
 * Delete every message in a folder for good.
 *
 * CLOSE expunges what the delete flagged, so the folder is empty once the
 * session ends.
 */
export async function emptyMailFolder(
  params: AccountOwner & { folder: string },
): Promise<{ folder: string; messages: number }> {
  return withMailbox(params.accountId, async ({ mailbox }) => {
    await mailbox.mailboxOpen(params.folder);
    await mailbox.messageDelete("1:*");
    await mailbox.mailboxClose();

    const count = await deleteMessagesWithAttachments({
      where: { accountId: params.accountId, folder: params.folder },
    });

    return { folder: params.folder, messages: count };
  });
}

/** What the server did with a move. */
export type MoveOutcome = { moved: true; uid: string | null } | { moved: false };

/**
 * Move a message to a different folder on the IMAP server.
 *
 * Reports the UID the message carries in its new folder when the server sends
 * one (UIDPLUS), so a caller can keep its own row pointing at the message. A
 * server that refuses the move answers `moved: false`; the connection's
 * troubles never reach the caller as a throw.
 */
export async function moveMessage(
  accountId: string,
  folder: string,
  uid: string | number,
  destination: string,
): Promise<MoveOutcome> {
  const { mailbox } = await connectImap(accountId);
  const numericUid = toUid(uid);

  try {
    await mailbox.mailboxOpen(folder);
    const result = await mailbox.messageMove([numericUid], destination, { uid: true });
    if (!result) {
      console.warn(
        `[imap] Server did not move UID ${uid} from ${folder} to ${destination} (account ${accountId})`,
      );
      return { moved: false };
    }

    const newUid = result.uidMap?.get(numericUid);
    return { moved: true, uid: newUid === undefined ? null : String(newUid) };
  } catch (err) {
    console.warn(
      `[imap] Failed to move UID ${uid} from ${folder} to ${destination} (account ${accountId}):`,
      err,
    );
    return { moved: false };
  } finally {
    try {
      await mailbox.mailboxClose();
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to close the IMAP client:", err);
    }
  }
}

/**
 * Delete a message on the IMAP server by setting the \Deleted flag.
 *
 * This marks the message for deletion. The server will expunge it on
 * the next CHECK/EXPUNGE or when the mailbox is closed.
 *
 * Best-effort: does not throw if the server is unreachable.
 */
export async function deleteMessage(
  accountId: string,
  folder: string,
  uid: string | number,
): Promise<void> {
  const { mailbox } = await connectImap(accountId);
  const numericUid = toUid(uid);

  try {
    await mailbox.mailboxOpen(folder);
    await mailbox.messageDelete([numericUid], { uid: true });
  } catch {
    console.warn(`[imap] Failed to delete UID ${uid} from ${folder} (account ${accountId})`);
  } finally {
    try {
      await mailbox.mailboxClose();
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to close the IMAP client:", err);
    }
  }
}

/**
 * Batch-sync multiple messages' flags to the IMAP server.
 *
 * Groups messages by folder to minimize mailbox open/close cycles.
 *
 * Best-effort: does not throw if the server is unreachable.
 */
export async function syncMessagesBatch(
  accountId: string,
  messages: Array<{
    uid: string | number;
    folder: string;
    isRead?: boolean;
    isStarred?: boolean;
  }>,
): Promise<void> {
  if (messages.length === 0) return;

  const { mailbox } = await connectImap(accountId);

  try {
    // Group by folder
    const byFolder = new Map<string, typeof messages>();
    for (const msg of messages) {
      const group = byFolder.get(msg.folder) ?? [];
      group.push(msg);
      byFolder.set(msg.folder, group);
    }

    for (const [folder, group] of byFolder) {
      await mailbox.mailboxOpen(folder);

      // Process each message in the group
      for (const msg of group) {
        const numericUid = toUid(msg.uid);
        const flagsToSet: string[] = [];
        const flagsToRemove: string[] = [];

        if (msg.isRead !== undefined) {
          if (msg.isRead) flagsToSet.push(FLAG_SEEN);
          else flagsToRemove.push(FLAG_SEEN);
        }

        if (msg.isStarred !== undefined) {
          if (msg.isStarred) flagsToSet.push(FLAG_FLAGGED);
          else flagsToRemove.push(FLAG_FLAGGED);
        }

        if (flagsToSet.length > 0) {
          await mailbox.messageFlagsAdd([numericUid], flagsToSet, { uid: true });
        }

        if (flagsToRemove.length > 0) {
          await mailbox.messageFlagsRemove([numericUid], flagsToRemove, { uid: true });
        }
      }

      await mailbox.mailboxClose();
    }
  } catch {
    console.warn(`[imap] Failed batch flag sync for account ${accountId}`);
  } finally {
    try {
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to close the IMAP client:", err);
    }
  }
}

/**
 * Read a message's source from the server and parse it.
 *
 * The session is closed either way. Everything that needs a message's headers,
 * its body or its attachments goes through here.
 */
/** The parser's files, each with the id an html body may name it by. */
function parsedAttachments(files: ParsedMail["attachments"]): ParsedAttachment[] {
  return files.map((file) => ({
    filename: file.filename,
    contentType: file.contentType,
    content: file.content,
    contentId: file.cid ?? null,
  }));
}

async function withParsedMessage<T>(
  message: { accountId: string; folder: string; uid: string },
  run: (parsed: ParsedMail, source: Buffer) => Promise<T>,
): Promise<T> {
  const { mailbox } = await connectImap(message.accountId);

  try {
    await mailbox.mailboxOpen(message.folder);
    const fetched = await mailbox.fetchOne(message.uid, { uid: true, source: true }, { uid: true });
    if (!fetched || !fetched.source) {
      throw new Error(`No source returned for UID ${message.uid} in ${message.folder}`);
    }
    return await run(await simpleParser(fetched.source), fetched.source);
  } finally {
    try {
      await mailbox.mailboxClose();
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to close the IMAP client:", err);
    }
  }
}

/** What an on-demand save did. */
export interface SavedAttachments {
  /** Every file the message carries, with a path on the ones now on disk. */
  attachments: MailAttachmentMeta[];
  /** Names written by this call. */
  written: string[];
}

/**
 * Write a message's attachments into the user's workspace.
 *
 * The bytes only exist in the message source, so this reads it again; the
 * names came from the body fetch. A file already on disk is answered without
 * opening a connection at all. Returns null when the message is gone.
 */
export async function saveMessageAttachments(params: {
  userId: string;
  messageId: string;
  filenames?: string[];
}): Promise<SavedAttachments | null> {
  const message = await prisma.emailMessage.findFirst({
    where: { id: params.messageId, account: { userId: params.userId } },
    include: { account: { select: { userId: true } } },
  });
  if (!message) return null;

  let known = mailAttachmentsFrom(message.attachments);
  // Nothing is known about a message nobody has opened yet: read it first, so a
  // save straight from a listing still finds the files.
  if (known.length === 0 && !message.bodyText && !message.bodyHtml) {
    known = (await fetchMessageBody(message.id))?.attachments ?? [];
  }
  if (known.length === 0) return { attachments: [], written: [] };

  const wanted = params.filenames?.length ? params.filenames : known.map((file) => file.filename);
  const unknown = wanted.filter((name) => !known.some((file) => file.filename === name));
  if (unknown.length > 0) {
    throw new Error(
      `Message ${params.messageId} carries no attachment named ${unknown.join(", ")}. It has: ${known.map((file) => file.filename).join(", ")}`,
    );
  }

  const missing = known.filter((file) => !file.path && wanted.includes(file.filename));
  if (missing.length === 0) {
    return { attachments: known, written: [] };
  }

  return withParsedMessage(message, async (parsed) => {
    const written = await collectMailAttachments({
      userId: message.account.userId,
      messageId: message.id,
      attachments: parsedAttachments(parsed.attachments),
      write: { filenames: new Set(missing.map((file) => file.filename)) },
    });

    // The names come from the same source, so the two lists line up.
    const merged = known.map(
      (file) => written.find((entry) => entry.filename === file.filename) ?? file,
    );
    await prisma.emailMessage.update({
      where: { id: message.id },
      data: { attachments: attachmentsJson(merged) },
    });

    return {
      attachments: merged,
      written: written.filter((file) => file.path).map((file) => file.filename),
    };
  });
}

/**
 * Fetch the full message body from IMAP, parse it, and store it in the DB.
 *
 * The headers come along: the thread ids and the Cc list only exist in the
 * source, and answering a message without them starts a new thread. So do the
 * attachments, whose names and sizes come from the same parse.
 * Returns the updated message with body fields populated, or null on failure.
 */
export async function fetchMessageBody(messageId: string): Promise<{
  bodyPreview: string | null;
  bodyHtml: string | null;
  bodyText: string | null;
  cc: string | null;
  messageId: string | null;
  references: string | null;
  attachments: MailAttachmentMeta[];
} | null> {
  const message = await prisma.emailMessage.findUnique({
    where: { id: messageId },
    include: { account: { select: { userId: true } } },
  });
  if (!message) return null;

  try {
    return await withParsedMessage(message, async (parsed) => {
      const bodyHtml = storedBodyHtml(sanitizePostgresString(parsed.html));
      const bodyText = emailBodyText({ text: parsed.text, html: parsed.html });
      const ccObjects = parsed.cc ? (Array.isArray(parsed.cc) ? parsed.cc : [parsed.cc]) : [];
      const cc = addressListToString(ccObjects.flatMap((object) => object.value));
      const rfcMessageId = parsed.messageId ? sanitizePostgresString(parsed.messageId) : null;
      const references = Array.isArray(parsed.references)
        ? parsed.references.join(" ")
        : (parsed.references ?? null);

      // A message without these headers keeps what the sync already read.
      const threadData = {
        ...(cc ? { cc } : {}),
        ...(rfcMessageId ? { messageId: rfcMessageId } : {}),
        ...(references ? { references: sanitizePostgresString(references) } : {}),
      };

      // Names and sizes only: the bytes are written when someone asks for them.
      // A file already on disk keeps the path an earlier read gave it.
      const known = mailAttachmentsFrom(message.attachments);
      const attachments = await collectMailAttachments({
        userId: message.account.userId,
        messageId,
        attachments: parsedAttachments(parsed.attachments),
      })
        .then((collected) =>
          collected.map((file) => ({
            ...file,
            path: known.find((entry) => entry.filename === file.filename)?.path ?? null,
          })),
        )
        .catch((err: unknown) => {
          console.error(`[imap] Failed to read attachments of message ${messageId}:`, err);
          return known;
        });

      const updated = await prisma.emailMessage.update({
        where: { id: messageId },
        data: {
          bodyPreview: sanitizePostgresString(bodyText?.slice(0, 500)) ?? null,
          bodyHtml,
          bodyText: sanitizePostgresString(bodyText),
          attachments: attachments.length > 0 ? attachmentsJson(attachments) : Prisma.DbNull,
          ...threadData,
        },
      });

      return {
        bodyPreview: updated.bodyPreview,
        bodyHtml: updated.bodyHtml,
        bodyText: updated.bodyText,
        cc: updated.cc,
        messageId: updated.messageId,
        references: updated.references,
        attachments,
      };
    });
  } catch (err) {
    console.error(`[imap] Failed to fetch body for message ${messageId}:`, err);
    return null;
  }
}

/**
 * Read a message's headers as the server delivered them.
 *
 * They never reach the row, so every read opens the mailbox: the Received
 * chain, the authentication results and the signature are what says where a
 * message came from and who to report it to. `names` keeps only those headers.
 * Returns null when the message is not the user's, or is gone from the server.
 */
export async function fetchMessageHeaders(params: {
  userId: string;
  messageId: string;
  names?: string[];
}): Promise<RawHeader[] | null> {
  const message = await prisma.emailMessage.findFirst({
    where: { id: params.messageId, account: { userId: params.userId } },
    select: { id: true, accountId: true, folder: true, uid: true },
  });
  if (!message) return null;

  const wanted = new Set(
    (params.names ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean),
  );

  try {
    return await withParsedMessage(message, async (_parsed, source) => {
      const headers = readHeaderList(source);
      return wanted.size > 0
        ? headers.filter((header) => wanted.has(header.name.toLowerCase()))
        : headers;
    });
  } catch (err) {
    console.error(`[imap] Failed to read headers of message ${params.messageId}:`, err);
    return null;
  }
}
