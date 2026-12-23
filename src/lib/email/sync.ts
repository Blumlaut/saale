import type { FetchMessageObject, FetchQueryObject, MessageEnvelopeObject } from "imapflow";
import { ImapFlow } from "imapflow";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { discoverFolders } from "@/lib/email/folders";
import { parseThreadHeaders } from "@/lib/email/header";
import { addressListToString, sanitizePostgresString } from "@/lib/email/utils";
import { chunk, IN_LIST_CHUNK_SIZE } from "@/lib/db-batch";
import { notifyNewMail, type NewMailSummary } from "@/lib/notifications/new-email";
import { deleteMessagesWithAttachments } from "@/lib/email/attachments";
import { PENDING_UID_PREFIX } from "@/lib/email/drafts";
import { newId } from "@/lib/ids";

/** createMany binds every column of every row (10 here); keep batches well under the cap. */
const CREATE_BATCH_SIZE = 2000;
/**
 * Envelopes held in memory at once. The fetch iterator is drained in batches of
 * this size so a full sync of a huge folder stays memory-bounded, and so the
 * rows that did arrive are committed when the iterator fails halfway.
 */
const MESSAGES_PER_BATCH = CREATE_BATCH_SIZE;

/** The headers a conversation is grouped by; they are not in the envelope. */
const THREAD_HEADER_KEYS = ["message-id", "references"];

/** Everything the sync reads from a message: its envelope, its flags and its thread ids. */
const ENVELOPE_QUERY: FetchQueryObject = {
  uid: true,
  envelope: true,
  flags: true,
  headers: THREAD_HEADER_KEYS,
};

/**
 * Envelopes the reconcile pass reads for one folder per run. A folder that is
 * new to us can hold thousands of messages; the rest arrive on later runs.
 */
const RECONCILE_FETCH_CAP = 200;

/** Rows per folder whose flags are read on one run, until every row has them. */
const FLAG_BACKFILL_CAP = 500;

/** An IMAP envelope, parsed once, ready to be written. */
interface ParsedEmailRow {
  uid: string;
  data: {
    uid: string;
    fromName: string | null;
    fromEmail: string;
    to: string;
    cc: string | null;
    messageId: string | null;
    references: string | null;
    subject: string;
    /** imapflow hands this over as `Date | string`; Postgres accepts both. */
    date: Date | string;
    folder: string;
    isRead: boolean;
    isStarred: boolean;
    isDraft: boolean;
  };
}

/**
 * Parse an IMAP envelope into its DB row (headers only).
 *
 * Body fields are left alone: a message already in the DB keeps the body that
 * was fetched when it was last opened. Nulling them here would blank out
 * today's mail on every run, because `SINCE` matches by day and re-fetches the
 * whole of today each time.
 */
function parseEmailRow(msg: FetchMessageObject, folder: string): ParsedEmailRow {
  const uid = String(msg.uid ?? "");
  const envelope = msg.envelope as MessageEnvelopeObject | undefined;
  const flags = msg.flags ?? new Set<string>();
  const flagsArray = flags instanceof Set ? Array.from(flags) : [];

  const fromAddr = envelope?.from?.[0];
  const fromName = fromAddr?.name || null;
  const fromEmail = fromAddr?.address || "";
  const toList = addressListToString(envelope?.to);
  const ccList = addressListToString(envelope?.cc);
  const subject = envelope?.subject || "(no subject)";
  const date = envelope?.date || new Date();
  const thread = parseThreadHeaders(msg.headers);

  return {
    uid,
    data: {
      uid,
      fromName: sanitizePostgresString(fromName),
      fromEmail: sanitizePostgresString(fromEmail) ?? "",
      to: sanitizePostgresString(toList) ?? "",
      cc: sanitizePostgresString(ccList),
      messageId: sanitizePostgresString(thread.messageId),
      references: sanitizePostgresString(thread.references),
      subject: sanitizePostgresString(subject) ?? "(no subject)",
      date,
      folder,
      isRead: flagsArray.includes("\\Seen"),
      isStarred: flagsArray.includes("\\Flagged"),
      // A discarded draft keeps its flag in the folder the server parks it in.
      isDraft: flagsArray.includes("\\Draft"),
    },
  };
}

/**
 * Upsert a batch of envelopes in as few round trips as possible: one
 * existence lookup per chunk of UIDs, one `createMany` for the new rows, one
 * update per existing row. The old code made a findUnique plus a write per
 * message, which dominates the run on a busy INBOX.
 *
 * A single failing row is reported against its UID and does not stop the
 * batch, matching the old per-message behaviour.
 */
async function upsertEmailMessages(
  messages: FetchMessageObject[],
  accountId: string,
  folder: string,
): Promise<{
  created: number;
  updated: number;
  errors: string[];
  /** The rows that were written, so the caller can announce what is new. */
  createdMessages: ParsedEmailRow["data"][];
}> {
  const parsed = messages.map((msg) => parseEmailRow(msg, folder));
  const errors: string[] = [];

  // Which UIDs already have a row in this account + folder, and what it read
  // of the thread: an envelope can arrive without the ids a body fetch stored.
  const existingByUid = new Map<
    string,
    { id: string; messageId: string | null; references: string | null }
  >();
  for (const uidChunk of chunk(
    parsed.map((p) => p.uid),
    IN_LIST_CHUNK_SIZE,
  )) {
    const existing = await prisma.emailMessage.findMany({
      where: { accountId, folder, uid: { in: uidChunk } },
      select: { uid: true, id: true, messageId: true, references: true },
    });
    for (const row of existing) existingByUid.set(row.uid, row);
  }

  const toCreate = parsed.filter((p) => !existingByUid.has(p.uid));
  const toUpdate = parsed.filter((p) => existingByUid.has(p.uid));

  let created = 0;
  const createdMessages: ParsedEmailRow["data"][] = [];
  for (const batch of chunk(toCreate, CREATE_BATCH_SIZE)) {
    const rows = batch.map((p) => ({ id: newId(), ...p.data, accountId }));
    try {
      await prisma.emailMessage.createMany({ data: rows });
      created += rows.length;
      createdMessages.push(...batch.map((p) => p.data));
    } catch (err) {
      // A single bad row would otherwise discard the whole batch; retry
      // message by message so one error does not block the rest.
      const batchErr = err as Error;
      console.error(
        `[email-sync] Bulk create in ${folder} failed, retrying per message:`,
        batchErr.message,
        batchErr.cause,
      );
      for (const row of rows) {
        try {
          await prisma.emailMessage.create({ data: row });
          created++;
          createdMessages.push(row);
        } catch (rowErr) {
          const msgErr = rowErr as Error;
          console.error(
            `[email-sync] Failed to create message UID ${row.uid} in ${folder}:`,
            msgErr.message,
            msgErr.cause,
          );
          errors.push(
            `Failed to process message UID ${row.uid}: ${msgErr.message}${msgErr.cause ? ` (${String(msgErr.cause)})` : ""}`,
          );
        }
      }
    }
  }

  let updated = 0;
  for (const p of toUpdate) {
    const existing = existingByUid.get(p.uid);
    if (!existing) continue;
    try {
      await prisma.emailMessage.update({
        where: { id: existing.id },
        data: {
          ...p.data,
          messageId: existing.messageId ?? p.data.messageId,
          references: existing.references ?? p.data.references,
        },
      });
      updated++;
    } catch (err) {
      const msgErr = err as Error;
      console.error(
        `[email-sync] Failed to update message UID ${p.uid} in ${folder}:`,
        msgErr.message,
        msgErr.cause,
      );
      errors.push(
        `Failed to process message UID ${p.uid}: ${msgErr.message}${msgErr.cause ? ` (${String(msgErr.cause)})` : ""}`,
      );
    }
  }

  return { created, updated, errors, createdMessages };
}

/**
 * Read the flags of rows stored before the draft flag was kept, a batch at a
 * time. A message's \\Draft flag is the only way to tell a draft the server
 * parked in another folder from received mail, so every row needs one.
 */
async function backfillDraftFlags(
  mailbox: ImapFlow,
  accountId: string,
  folder: string,
): Promise<number> {
  const unknown = await prisma.emailMessage.findMany({
    // A draft the server never answered for has no UID to ask about, so asking
    // for it again on every run would hold the batch and never get past it.
    where: { accountId, folder, isDraft: null, NOT: { uid: { startsWith: PENDING_UID_PREFIX } } },
    select: { uid: true },
    take: FLAG_BACKFILL_CAP,
  });
  const uids = unknown.map((row) => Number(row.uid)).filter((uid) => Number.isFinite(uid));
  if (uids.length === 0) return 0;

  let read = 0;
  for await (const message of mailbox.fetch(uids, { uid: true, flags: true }, { uid: true })) {
    const isDraft = message.flags instanceof Set && message.flags.has("\\Draft");
    try {
      await prisma.emailMessage.updateMany({
        where: { accountId, folder, uid: String(message.uid) },
        data: { isDraft },
      });
      read++;
    } catch (err) {
      console.error(`[email-sync] Failed to store the draft flag of UID ${message.uid}:`, err);
    }
  }
  return read;
}

/**
 * Bring one folder in line with the UID list the server holds.
 *
 * `SINCE` only sees mail that arrived after the last run, so a message another
 * client moved into this folder, or a draft a phone saved, never shows up here;
 * and a message moved away leaves a row pointing at a mailbox that no longer
 * holds it. The folder's UID list settles both. Returns null when the search
 * brought no list, because an unreadable answer is not an empty mailbox and the
 * rows are all we have.
 */
async function reconcileFolder(
  mailbox: ImapFlow,
  accountId: string,
  folder: string,
): Promise<{
  created: number;
  removed: number;
  errors: string[];
  createdMessages: ParsedEmailRow["data"][];
} | null> {
  // Rows created after this instant were never part of the server's answer:
  // a draft saved while this sweep runs must not read as gone.
  const listedAt = new Date();
  const serverUids = await mailbox.search({ all: true }, { uid: true });
  if (!Array.isArray(serverUids)) {
    console.warn(`[email-sync] Folder ${folder}: UID search gave no list, keeping its rows`);
    return null;
  }

  const onServer = new Set(serverUids.map(String));
  const local = await prisma.emailMessage.findMany({
    where: { accountId, folder },
    select: { uid: true, createdAt: true },
  });
  const known = new Set(local.map((row) => row.uid));

  const missing = serverUids.filter((uid) => !known.has(String(uid)));
  if (missing.length > RECONCILE_FETCH_CAP) {
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(
      `[email-sync] Folder ${folder}: ${missing.length} messages here are not stored yet, reading ${RECONCILE_FETCH_CAP} this run`,
    );
  }

  let created = 0;
  const createdMessages: ParsedEmailRow["data"][] = [];
  const errors: string[] = [];
  const wanted = missing.slice(0, RECONCILE_FETCH_CAP);
  if (wanted.length > 0) {
    const batch: FetchMessageObject[] = [];
    for await (const msg of mailbox.fetch(wanted, ENVELOPE_QUERY, { uid: true })) {
      batch.push(msg);
    }
    const outcome = await upsertEmailMessages(batch, accountId, folder);
    created = outcome.created;
    createdMessages.push(...outcome.createdMessages);
    errors.push(...outcome.errors);
  }

  let removed = 0;
  const vanished = local
    .filter(
      (row) =>
        !onServer.has(row.uid) &&
        !row.uid.startsWith(PENDING_UID_PREFIX) &&
        row.createdAt < listedAt,
    )
    .map((row) => row.uid);
  for (const gone of chunk(vanished, IN_LIST_CHUNK_SIZE)) {
    removed += await deleteMessagesWithAttachments({
      where: {
        accountId,
        folder,
        uid: { in: gone },
        createdAt: { lt: listedAt },
        NOT: { uid: { startsWith: PENDING_UID_PREFIX } },
      },
    });
  }

  if (created > 0 || removed > 0) {
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(
      `[email-sync] Folder ${folder}: reconciled, ${created} added, ${removed} gone from the server`,
    );
  }
  return { created, removed, errors, createdMessages };
}

/** Most new inbox messages one sync keeps to describe; the rest become a count. */
const MAX_ANNOUNCED_MESSAGES = 25;

/** Only INBOX is news. Sent, Drafts and Archive gain rows that need no alert. */
function isInbox(folder: string): boolean {
  return folder.toUpperCase() === "INBOX";
}

/**
 * Add the unread messages of a created batch to the notification list, and
 * count all of them. Returns how many were unread, including the ones the list
 * had no room for.
 */
function collectNewInbox(messages: ParsedEmailRow["data"][], into: NewMailSummary[]): number {
  let unread = 0;
  for (const message of messages) {
    if (message.isRead) continue;
    unread++;
    if (into.length >= MAX_ANNOUNCED_MESSAGES) continue;
    into.push({
      fromName: message.fromName,
      fromEmail: message.fromEmail,
      subject: message.subject,
    });
  }
  return unread;
}

/**
 * Sync a single email account via IMAP.
 * Uses incremental sync based on lastSyncedAt timestamp.
 */
export async function syncEmailAccount(accountId: string): Promise<{
  newMessages: number;
  updatedMessages: number;
  errors: string[];
}> {
  const account = await prisma.emailAccount.findUnique({
    where: { id: accountId },
  });

  if (!account || !account.enabled) {
    throw new Error(`Email account ${accountId} not found or disabled`);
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

  let newMessages = 0;
  let updatedMessages = 0;
  const errors: string[] = [];
  // A first sync walks the whole mailbox: those messages are history, not news.
  const isFirstSync = account.lastSyncedAt === null;
  const newInbox: NewMailSummary[] = [];
  let newInboxCount = 0;

  try {
    await mailbox.connect();

    // Discover actual folder names from the server
    const { allFolders, special, listed } = await discoverFolders(mailbox);
    // Sync all folders, not just special-use ones
    const folders: string[] = ["INBOX", ...allFolders];
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(`[email-sync] Syncing folders: ${folders.join(", ")}`);
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(`[email-sync] Special-use map: ${JSON.stringify(special)}`);

    // Cache all remote folders and special-use mapping on the account
    await prisma.emailAccount.update({
      where: { id: accountId },
      data: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma Json type
        cachedFolders: allFolders as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma Json type
        specialFolders: special as any,
      },
    });

    const lastSyncedAt = account.lastSyncedAt;
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(`[email-sync] lastSyncedAt: ${lastSyncedAt ?? "null (full sync)"}`);

    // The UIDVALIDITY each folder had when its rows were written. UIDs only mean
    // anything within one of them, so a change renumbers the whole mailbox.
    const folderUidValidity = (account.folderUidValidity as Record<string, string> | null) ?? {};

    for (const folder of folders) {
      try {
        await mailbox.mailboxOpen(folder);
        // The folder the server opened is the folder we record. A server that
        // resolves the name to another mailbox would file its mail under ours.
        const opened = mailbox.mailbox || null;
        const openedPath = opened?.path ?? null;
        if (openedPath && openedPath !== folder) {
          const message = `The server opened ${openedPath} for ${folder}`;
          console.error(`[email-sync] ${message}, leaving it alone`);
          errors.push(message);
          continue;
        }
        // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
        console.log(`[email-sync] Folder ${folder}: opened`);

        const uidValidity = opened?.uidValidity ? String(opened.uidValidity) : null;
        const knownUidValidity = folderUidValidity[folder];
        const renumbered = Boolean(
          uidValidity && knownUidValidity && knownUidValidity !== uidValidity,
        );
        if (renumbered) {
          // Every message here got a new UID, so the rows we hold name other
          // mail now. Drop them and read the folder from the start again.
          const dropped = await deleteMessagesWithAttachments({ where: { accountId, folder } });
          // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
          console.log(
            `[email-sync] Folder ${folder}: UIDVALIDITY ${knownUidValidity} became ${uidValidity}, dropped ${dropped} rows and re-reading it`,
          );
        }
        if (uidValidity) folderUidValidity[folder] = uidValidity;

        // Build search criteria
        const searchOpts: Record<string, unknown> = {};
        if (lastSyncedAt && !renumbered) {
          searchOpts.since = lastSyncedAt;
        }

        const uids = await mailbox.search(searchOpts);
        const uidCount = Array.isArray(uids) ? uids.length : 0;
        // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
        console.log(`[email-sync] Folder ${folder}: ${uidCount} messages found`);

        // Fetch only headers (envelope, flags and the thread ids). bodies are
        // fetched on-demand.
        if (uids && uids.length > 0) {
          // Upsert the folder's envelopes a batch at a time: the old per-message
          // loop made one existence check plus one write per message, which
          // dominated the run on a busy INBOX. The iterator is drained into a
          // batch and flushed once it is full, so a folder with tens of thousands
          // of messages neither holds every envelope in memory nor loses the
          // batches already written if the fetch fails midway.
          let batch: FetchMessageObject[] = [];
          const flush = async () => {
            if (batch.length === 0) return;
            const outcome = await upsertEmailMessages(batch, accountId, folder);
            newMessages += outcome.created;
            updatedMessages += outcome.updated;
            errors.push(...outcome.errors);
            if (isInbox(folder) && !isFirstSync) {
              newInboxCount += collectNewInbox(outcome.createdMessages, newInbox);
            }
            batch = [];
          };

          for await (const msg of mailbox.fetch(uids, ENVELOPE_QUERY)) {
            batch.push(msg);
            if (batch.length >= MESSAGES_PER_BATCH) await flush();
          }
          await flush();
        }

        // What `SINCE` cannot see: mail filed here by another client, and rows
        // for mail that left this folder.
        const reconciled = await reconcileFolder(mailbox, accountId, folder);
        if (reconciled) {
          newMessages += reconciled.created;
          errors.push(...reconciled.errors);
          if (isInbox(folder) && !isFirstSync) {
            newInboxCount += collectNewInbox(reconciled.createdMessages, newInbox);
          }
        }

        const flagsRead = await backfillDraftFlags(mailbox, accountId, folder);
        if (flagsRead > 0) {
          // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
          console.log(`[email-sync] Folder ${folder}: read the flags of ${flagsRead} stored rows`);
        }

        // The server's own count is the truth this folder is meant to mirror. A
        // difference is either the per-run read cap or drift worth reading about.
        const onServer = opened?.exists ?? null;
        if (typeof onServer === "number") {
          const held = await prisma.emailMessage.count({ where: { accountId, folder } });
          if (held !== onServer) {
            // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
            console.log(
              `[email-sync] Folder ${folder}: the server holds ${onServer} messages and ${held} are stored`,
            );
          }
        }
      } catch (err) {
        const folderErr = err as Error & {
          responseStatus?: string;
          responseText?: string;
          executedCommand?: string;
          response?: unknown;
        };
        // Folders that appear in LIST but don't actually exist (e.g. sieve
        // virtual folders on Mailcow). skip silently
        if (folderErr.responseText?.includes("doesn't exist")) {
          // eslint-disable-next-line no-console -- debug logging
          console.log(`[email-sync] Skipping non-existent folder ${folder}`);
        } else {
          console.error(
            `[email-sync] Failed to sync folder ${folder}:`,
            folderErr.message,
            folderErr.responseStatus,
            folderErr.responseText,
            folderErr.executedCommand,
            folderErr.cause,
          );
          const detail = [
            folderErr.responseStatus,
            folderErr.responseText,
            folderErr.cause ? String(folderErr.cause) : null,
          ]
            .filter(Boolean)
            .join(" | ");
          errors.push(
            `Failed to sync folder ${folder}: ${folderErr.message}${detail ? ` (${detail})` : ""}`,
          );
        }
      } finally {
        try {
          await mailbox.mailboxClose();
        } catch (err) {
          console.error(`Failed to close mailbox ${folder}:`, err);
        }
      }
    }

    // Mail in a folder the server no longer lists moved somewhere else, or the
    // folder is gone. Keeping its rows would show mail that is not there.
    if (listed) {
      const orphaned = await prisma.emailMessage.findMany({
        where: { accountId, folder: { notIn: folders } },
        select: { folder: true },
      });
      for (const folder of new Set(orphaned.map((row) => row.folder))) {
        const removed = await deleteMessagesWithAttachments({ where: { accountId, folder } });
        // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
        console.log(
          `[email-sync] Folder ${folder} is not on the server any more, dropped ${removed} rows`,
        );
      }
    }

    // Update last synced timestamp
    await prisma.emailAccount.update({
      where: { id: accountId },
      data: {
        lastSyncedAt: new Date(),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma Json type
        folderUidValidity: folderUidValidity as any,
      },
    });
  } catch (err) {
    errors.push(`Connection error: ${(err as Error).message}`);
  } finally {
    try {
      await mailbox.logout();
    } catch (err) {
      console.error("Failed to log out of IMAP:", err);
    }
  }

  // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
  console.log(
    `[email-sync] Done: ${newMessages} new, ${updatedMessages} updated, ${errors.length} errors`,
  );
  if (errors.length > 0) {
    // eslint-disable-next-line no-console -- debug logging for sync troubleshooting
    console.log(`[email-sync] Errors:`, errors);
  }

  await recordSyncOutcome(accountId, errors);

  if (newInboxCount > 0) {
    await notifyNewMail({
      userId: account.userId,
      accountId,
      address: account.email,
      messages: newInbox,
      total: newInboxCount,
    });
  }

  return { newMessages, updatedMessages, errors };
}

/**
 * Throw the account's local copy away and sync it again from scratch.
 *
 * A row's identity is the UID it holds, so a mailbox whose UIDs changed (moved
 * between servers, renumbered) is cheaper to re-read than to repair. Bodies,
 * tags and summaries go with the rows: a body is fetched again the next time
 * the message is opened, and the jobs that classify mail run over it anew.
 */
export async function refreshEmailAccount(accountId: string): Promise<{
  newMessages: number;
  updatedMessages: number;
  errors: string[];
}> {
  await deleteMessagesWithAttachments({ where: { accountId } });
  await prisma.emailAccount.update({
    where: { id: accountId },
    data: { lastSyncedAt: null },
  });
  return syncEmailAccount(accountId);
}

/** Longest error string kept on the account row. enough to identify the cause. */
const MAX_SYNC_ERROR_LENGTH = 500;

/**
 * Persist the result of a sync attempt on the account.
 *
 * Without this an account pointing at a server that rejects its credentials is
 * indistinguishable from an empty mailbox: the row says "0 messages", the
 * refresh job keeps failing in the server log, and nothing tells the user.
 */
async function recordSyncOutcome(accountId: string, errors: string[]): Promise<void> {
  try {
    if (errors.length === 0) {
      await prisma.emailAccount.update({
        where: { id: accountId },
        data: { lastSyncError: null, lastSyncErrorAt: null },
      });
      return;
    }

    await prisma.emailAccount.update({
      where: { id: accountId },
      data: {
        lastSyncError: sanitizePostgresString(errors.join("; ").slice(0, MAX_SYNC_ERROR_LENGTH)),
        lastSyncErrorAt: new Date(),
      },
    });
  } catch (err) {
    console.error(`Failed to record sync outcome for email account ${accountId}:`, err);
  }
}

/**
 * Test an IMAP connection without syncing.
 */
export async function testImapConnection(params: {
  host: string;
  port: number;
  secure: boolean;
  email: string;
  password: string;
}): Promise<{ success: boolean; error?: string }> {
  const mailbox = new ImapFlow({
    host: params.host,
    port: params.port,
    secure: params.secure,
    auth: {
      user: params.email,
      pass: params.password,
    },
  });

  try {
    await mailbox.connect();
    await mailbox.logout();
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: (err as Error).message,
    };
  }
}
