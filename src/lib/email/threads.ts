import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { fetchMessageBody } from "@/lib/email/imap";
import { bodyNeedsRead, resolveInlineImages } from "@/lib/email/sanitize-html";
import { parseSearchTerms } from "@/lib/search/terms";
import type { EmailMessageDetail, MailAttachment, MailThread } from "@/types/mail";

/** Bodies are stored twice; a list entry never needs more than a preview. */
const SNIPPET_LENGTH = 500;

/** One page of a list view. */
const MAX_THREAD_LIMIT = 100;

/**
 * The id a conversation is filed under, as SQL sees it: the first Message-ID in
 * the message's References header, else its own Message-ID, else the row id.
 *
 * The first reference is the root of the chain, so every message of one
 * conversation names the same one. Angle brackets are punctuation around an id
 * and two servers disagree about sending them, so both sides are stripped.
 */
export const MAIL_THREAD_KEY = Prisma.sql`coalesce(
  (regexp_match(regexp_replace(coalesce(m.references, ''), '[<>]', '', 'g'), '[^[:space:]]+'))[1],
  nullif(
    regexp_replace(
      regexp_replace(coalesce(m."messageId", ''), '[<>]', '', 'g'),
      '^[[:space:]]+|[[:space:]]+$',
      '',
      'g'
    ),
    ''
  ),
  m.id
)`;

/** A mailbox to look in, resolved to the path this account's server uses. */
export interface MailFolderTarget {
  accountId: string;
  path: string;
}

/** What the thread list filters on. */
export interface MailThreadQuery {
  /**
   * The mailboxes to look in. An empty list matches nothing, an absent one
   * every folder of the user's accounts.
   */
  folderPaths?: MailFolderTarget[] | undefined;
  /** Folders to leave out, compared case-insensitively (each account's trash). */
  excludeFolders?: string[] | undefined;
  /** Restrict the list to one account. */
  accountId?: string | undefined;
  /** Folders whose newest message counts as a saved draft. */
  draftsFolders?: MailFolderTarget[] | undefined;
  search?: string | undefined;
  tag?: string | undefined;
  unread?: boolean | undefined;
  starred?: boolean | undefined;
  limit: number;
  offset: number;
}

/** One row of the thread query, as postgres returns it. */
interface ThreadRow {
  key: string;
  accountId: string;
  folder: string;
  subject: string;
  participants: Array<{ name: string | null; email: string }>;
  messageCount: number;
  unreadCount: number;
  hasAttachments: boolean;
  isStarred: boolean;
  isDraft: boolean;
  /** The newest message carries the server's \Draft flag. */
  lastIsDraft: boolean;
  snippet: string | null;
  lastMessageId: string;
  date: Date;
  tags: string[];
}

/** A whole message of one thread, as `GET /api/email/thread` reports it. */
interface DetailRow {
  id: string;
  uid: string;
  fromName: string | null;
  fromEmail: string;
  to: string;
  cc: string | null;
  subject: string;
  date: Date;
  bodyPreview: string | null;
  bodyHtml: string | null;
  bodyText: string | null;
  isRead: boolean;
  isStarred: boolean;
  isDraft: boolean;
  folder: string;
  tags: string[];
  attachments: unknown;
  accountId: string;
}

/** The columns the search layer matches in a mail row, without bodies. */
const SEARCH_FIELDS: Prisma.Sql[] = [
  Prisma.sql`m.subject`,
  Prisma.sql`m."fromName"`,
  Prisma.sql`m."fromEmail"`,
  Prisma.sql`coalesce(m."bodyPreview", left(m."bodyText", ${SNIPPET_LENGTH}))`,
];

/**
 * Every term has to appear in one of the fields. The terms and their patterns
 * come from the search layer, so a thread search reads a query the way the mail
 * search does.
 */
function searchPredicate(query: string): Prisma.Sql | null {
  const terms = parseSearchTerms(query);
  if (terms.length === 0) return null;

  const perTerm = terms.map(
    (term) =>
      Prisma.sql`(${Prisma.join(
        SEARCH_FIELDS.map((field) => Prisma.sql`${field} ILIKE ${term.like}`),
        " OR ",
      )})`,
  );
  return Prisma.sql`(${Prisma.join(perTerm, " AND ")})`;
}

/** Whether a (account, folder) pair of a row is one of the pairs named. */
function inFolders(
  accountId: Prisma.Sql,
  folder: Prisma.Sql,
  pairs: MailFolderTarget[],
): Prisma.Sql {
  return Prisma.sql`(${Prisma.join(
    pairs.map(
      (pair) => Prisma.sql`(${accountId} = ${pair.accountId} AND ${folder} = ${pair.path})`,
    ),
    " OR ",
  )})`;
}

/** Which messages a thread list may see, always bounded by the owner. */
function scopedPredicate(userId: string, opts: MailThreadQuery): Prisma.Sql {
  const clauses: Prisma.Sql[] = [Prisma.sql`a."userId" = ${userId}`];

  if (opts.accountId) clauses.push(Prisma.sql`m."accountId" = ${opts.accountId}`);
  if (opts.folderPaths && opts.folderPaths.length > 0) {
    clauses.push(inFolders(Prisma.sql`m."accountId"`, Prisma.sql`m.folder`, opts.folderPaths));
  }
  if (opts.excludeFolders && opts.excludeFolders.length > 0) {
    const lowered = opts.excludeFolders.map((folder) => folder.toLowerCase());
    clauses.push(Prisma.sql`lower(m.folder) <> ALL(${lowered}::text[])`);
  }
  if (opts.unread !== undefined) clauses.push(Prisma.sql`m."isRead" = ${!opts.unread}`);
  if (opts.starred !== undefined) clauses.push(Prisma.sql`m."isStarred" = ${opts.starred}`);
  if (opts.tag) clauses.push(Prisma.sql`${opts.tag} = ANY(m.tags)`);

  const search = searchPredicate(opts.search ?? "");
  if (search) clauses.push(search);

  return Prisma.join(clauses, " AND ");
}

function isDraftExpression(drafts: MailFolderTarget[] | undefined): Prisma.Sql {
  if (!drafts || drafts.length === 0) return Prisma.sql`false`;
  return inFolders(Prisma.sql`n."accountId"`, Prisma.sql`n.folder`, drafts);
}

/** Senders once each, in the order they first wrote. */
function dedupeParticipants(
  senders: Array<{ name: string | null; email: string }>,
): Array<{ name: string | null; email: string }> {
  const seen = new Set<string>();
  const participants: Array<{ name: string | null; email: string }> = [];
  for (const sender of senders) {
    const key = sender.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    participants.push({ name: sender.name, email: sender.email });
  }
  return participants;
}

/**
 * One page of the user's conversations, newest first.
 *
 * A conversation is grouped by its root id, so the row the list shows is the
 * newest message of the thread with what the rest of it adds: the count, the
 * unread count, every sender, and whether anything in it is starred or carries
 * a file.
 */
export async function listMailThreads(
  userId: string,
  opts: MailThreadQuery,
): Promise<{ threads: MailThread[]; hasMore: boolean }> {
  if (opts.folderPaths && opts.folderPaths.length === 0) return { threads: [], hasMore: false };

  const limit = Math.max(1, Math.min(Math.trunc(opts.limit), MAX_THREAD_LIMIT));
  const offset = Math.max(0, Math.trunc(opts.offset));

  const rows = await prisma.$queryRaw<ThreadRow[]>(Prisma.sql`
    WITH scoped AS (
      SELECT
        m.id,
        m."accountId",
        m.folder,
        m.subject,
        m.date,
        m."isRead",
        m."isStarred",
        m."isDraft",
        m.attachments,
        m.tags,
        m."fromName",
        m."fromEmail",
        coalesce(m."bodyPreview", left(m."bodyText", ${SNIPPET_LENGTH})) AS snippet,
        ${MAIL_THREAD_KEY} AS thread_key
      FROM "EmailMessage" m
      JOIN "EmailAccount" a ON a.id = m."accountId"
      WHERE ${scopedPredicate(userId, opts)}
    ),
    grouped AS (
      SELECT
        thread_key,
        count(*)::int AS "messageCount",
        count(*) FILTER (WHERE NOT "isRead")::int AS "unreadCount",
        coalesce(bool_or("isStarred"), false) AS "isStarred",
        coalesce(
          bool_or(jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) > 0),
          false
        ) AS "hasAttachments",
        json_agg(
          json_build_object('name', "fromName", 'email', "fromEmail") ORDER BY date ASC, id ASC
        ) AS participants
      FROM scoped
      GROUP BY thread_key
    ),
    newest AS (
      SELECT DISTINCT ON (thread_key) *
      FROM scoped
      ORDER BY thread_key, date DESC, id DESC
    )
    SELECT
      g.thread_key AS key,
      g."messageCount",
      g."unreadCount",
      g."isStarred",
      g."hasAttachments",
      g.participants,
      n."accountId",
      n.folder,
      n.subject,
      n.date,
      n.tags,
      n.snippet,
      n.id AS "lastMessageId",
      n."isDraft" AS "lastIsDraft",
      ${isDraftExpression(opts.draftsFolders)} AS "isDraft"
    FROM grouped g
    JOIN newest n ON n.thread_key = g.thread_key
    ORDER BY n.date DESC, n.id DESC
    LIMIT ${limit + 1} OFFSET ${offset}
  `);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  return { threads: page.map(toThread), hasMore };
}

function toThread(row: ThreadRow): MailThread {
  return {
    key: row.key,
    accountId: row.accountId,
    folder: row.folder,
    subject: row.subject,
    participants: dedupeParticipants(row.participants ?? []),
    messageCount: row.messageCount,
    unreadCount: row.unreadCount,
    hasAttachments: row.hasAttachments,
    isStarred: row.isStarred,
    isDraft: Boolean(row.isDraft || row.lastIsDraft),
    snippet: row.snippet ?? "",
    lastMessageId: row.lastMessageId,
    lastDate: row.date.toISOString(),
    tags: row.tags ?? [],
  };
}

/**
 * Every message of one conversation, oldest first.
 *
 * A body the sync stored is shown as it was kept. One whose inline images were
 * never written is read again, so the images it draws arrive with it.
 */
export async function loadMailThread(
  userId: string,
  params: {
    key: string;
    accountId?: string | undefined;
    /** Folders whose messages are saved drafts, so the reader can offer to edit them. */
    draftsFolders?: MailFolderTarget[] | undefined;
    /**
     * The folder the conversation is opened from. A mailbox shows its own mail,
     * so a conversation opened from the trash holds the trash's messages only.
     */
    folderPaths?: MailFolderTarget[] | undefined;
    /** Folders to leave out, compared case-insensitively (each account's trash). */
    excludeFolders?: string[] | undefined;
  },
): Promise<EmailMessageDetail[]> {
  const rows = await prisma.$queryRaw<DetailRow[]>(Prisma.sql`
    SELECT
      m.id,
      m.uid,
      m."fromName",
      m."fromEmail",
      m."to",
      m.cc,
      m.subject,
      m.date,
      m."bodyPreview",
      m."bodyHtml",
      m."bodyText",
      m."isRead",
      m."isStarred",
      m."isDraft",
      m.folder,
      m.tags,
      m.attachments,
      m."accountId"
    FROM "EmailMessage" m
    JOIN "EmailAccount" a ON a.id = m."accountId"
    WHERE a."userId" = ${userId}
      AND (${params.accountId ? Prisma.sql`m."accountId" = ${params.accountId}` : Prisma.sql`true`})
      AND ${
        params.folderPaths && params.folderPaths.length > 0
          ? inFolders(Prisma.sql`m."accountId"`, Prisma.sql`m.folder`, params.folderPaths)
          : Prisma.sql`true`
      }
      AND ${
        params.excludeFolders && params.excludeFolders.length > 0
          ? Prisma.sql`lower(m.folder) <> ALL(${params.excludeFolders.map((folder) => folder.toLowerCase())}::text[])`
          : Prisma.sql`true`
      }
      AND ${MAIL_THREAD_KEY} = ${params.key}
    ORDER BY m.date ASC, m.id ASC
  `);

  // A body kept by an older build, or one whose inline images were never
  // written, is read again once. A message nobody has opened stays without a
  // body until the reader asks for that message alone.
  const complete = await Promise.all(
    rows.map(async (row) => {
      if (!row.bodyHtml || !bodyNeedsRead(row.bodyHtml, row.attachments)) return row;
      const body = await fetchMessageBody(row.id);
      return body ? { ...row, ...body } : row;
    }),
  );

  const drafts = new Set(
    (params.draftsFolders ?? []).map((target) => `${target.accountId}\u0000${target.path}`),
  );

  return complete.map((row) => ({
    id: row.id,
    uid: row.uid,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    to: row.to,
    cc: row.cc,
    subject: row.subject,
    date: row.date.toISOString(),
    bodyPreview: row.bodyPreview,
    bodyHtml: resolveInlineImages(row.bodyHtml, row.attachments),
    bodyText: row.bodyText,
    isRead: row.isRead,
    isStarred: row.isStarred,
    folder: row.folder,
    tags: row.tags,
    attachments: (row.attachments as MailAttachment[] | null) ?? null,
    accountId: row.accountId,
    isDraft: Boolean(drafts.has(`${row.accountId}\u0000${row.folder}`) || row.isDraft),
  }));
}
