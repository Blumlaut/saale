import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { folderTargetFrom, specialFolder, trashFolderNames } from "@/lib/email/folders";
import { MAIL_ROLES, ROLE_ATTRIBUTES, buildUnified, nestFolders } from "@/lib/email/mailbox-tree";
import type { MailAccountMailboxes, MailboxesResponse, MailRole } from "@/types/mail";

/** How many tags the folder pane is given; the chatty tail of a tag cloud is noise there. */
const TAG_LIMIT = 50;

/** One folder that holds rows, with what it holds. */
interface FolderTotal {
  accountId: string;
  folder: string;
  total: number;
  unread: number;
}

function folderKey(accountId: string, folder: string): string {
  // Folders may carry any character, so the pair needs a separator that cannot.
  return `${accountId}\u0000${folder}`;
}

/**
 * The folder each role lives in on this account, or null where the server has
 * none. Every role appears, so a caller reads the map without checking keys.
 */
function roleMap(account: {
  specialFolders?: unknown;
  cachedFolders?: unknown;
}): Record<MailRole, string | null> {
  const target = folderTargetFrom(account);
  const special = {} as Record<MailRole, string | null>;
  for (const role of MAIL_ROLES) special[role] = specialFolder(target, ROLE_ATTRIBUTES[role]);
  return special;
}

/** Message and unread counts per folder, for every account the user owns. */
async function folderTotals(userId: string): Promise<FolderTotal[]> {
  const [totals, unread] = await Promise.all([
    prisma.emailMessage.groupBy({
      by: ["accountId", "folder"],
      where: { account: { userId } },
      _count: { _all: true },
    }),
    prisma.emailMessage.groupBy({
      by: ["accountId", "folder"],
      where: { account: { userId }, isRead: false },
      _count: { _all: true },
    }),
  ]);

  const unreadByFolder = new Map<string, number>();
  for (const row of unread) {
    unreadByFolder.set(folderKey(row.accountId, row.folder), row._count._all);
  }

  return totals.map((row) => ({
    accountId: row.accountId,
    folder: row.folder,
    total: row._count._all,
    unread: unreadByFolder.get(folderKey(row.accountId, row.folder)) ?? 0,
  }));
}

/** How often each tag sits on the user's mail, busiest first. */
async function tagCounts(userId: string): Promise<Array<{ name: string; count: number }>> {
  return prisma.$queryRaw<Array<{ name: string; count: number }>>(Prisma.sql`
    SELECT tag AS name, count(*)::int AS count
    FROM "EmailMessage" m
    JOIN "EmailAccount" a ON a.id = m."accountId"
    CROSS JOIN LATERAL unnest(m.tags) AS tag
    WHERE a."userId" = ${userId}
    GROUP BY tag
    ORDER BY count(*) DESC, tag ASC
    LIMIT ${TAG_LIMIT}
  `);
}

/** Every folder of an account, its tree, and the roles the server files it under. */
function accountMailboxes(
  account: {
    id: string;
    email: string;
    lastSyncedAt: Date | null;
    lastSyncError: string | null;
    cachedFolders: unknown;
    specialFolders: unknown;
  },
  totals: FolderTotal[],
): MailAccountMailboxes {
  const counts = new Map(totals.map((row) => [row.folder, row]));
  // INBOX is always a mailbox of its own, even for an account the sync has
  // never listed, because it is the folder every account has.
  const paths = new Set<string>(["INBOX", ...folderTargetFrom(account).folders]);
  for (const row of totals) paths.add(row.folder);

  const folders = [...paths].map((path) => ({
    path,
    total: counts.get(path)?.total ?? 0,
    unread: counts.get(path)?.unread ?? 0,
  }));

  return {
    id: account.id,
    email: account.email,
    lastSyncedAt: account.lastSyncedAt?.toISOString() ?? null,
    lastSyncError: account.lastSyncError,
    special: roleMap(account),
    folders: nestFolders(folders),
    total: folders.reduce((sum, folder) => sum + folder.total, 0),
    unread: folders.reduce((sum, folder) => sum + folder.unread, 0),
  };
}

/** What `GET /api/email/mailboxes` answers: the folder pane, in one read. */
export async function listUserMailboxes(userId: string): Promise<MailboxesResponse> {
  const accounts = await prisma.emailAccount.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      email: true,
      lastSyncedAt: true,
      lastSyncError: true,
      cachedFolders: true,
      specialFolders: true,
    },
  });

  const [totals, tags] = await Promise.all([folderTotals(userId), tagCounts(userId)]);

  const rows = accounts.map((account) =>
    accountMailboxes(
      account,
      totals.filter((row) => row.accountId === account.id),
    ),
  );

  return { accounts: rows, unified: buildUnified(rows), tags };
}

/**
 * The folder one role resolves to on each of the user's accounts.
 *
 * A mailbox the pane gathers across accounts ("Inbox", "Drafts") is as many
 * folders as the user has accounts, and each server names it its own way. An
 * account whose server has no such folder is left out.
 */
export async function resolveRolePaths(
  userId: string,
  params: { accountId?: string | undefined; role: MailRole },
): Promise<Array<{ accountId: string; path: string }>> {
  const accounts = await prisma.emailAccount.findMany({
    where: { userId, ...(params.accountId ? { id: params.accountId } : {}) },
    orderBy: { createdAt: "asc" },
    select: { id: true, cachedFolders: true, specialFolders: true },
  });

  const paths: Array<{ accountId: string; path: string }> = [];
  for (const account of accounts) {
    const path = specialFolder(folderTargetFrom(account), ROLE_ATTRIBUTES[params.role]);
    if (path) paths.push({ accountId: account.id, path });
  }
  return paths;
}

/**
 * The folders a `mailbox=` query parameter names, one per account that has it,
 * or null when the value names no role at all.
 */
export async function roleFolders(
  userId: string,
  params: { mailbox: string; accountId?: string | undefined },
): Promise<Array<{ accountId: string; path: string }> | null> {
  const role = MAIL_ROLES.find((candidate) => candidate === params.mailbox);
  if (!role) return null;
  return resolveRolePaths(userId, {
    role,
    ...(params.accountId ? { accountId: params.accountId } : {}),
  });
}

/** A list request named a mailbox or a folder that cannot be read. */
export class MailScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailScopeError";
  }
}

/** The folders a page of mail is read from: the list and the reader ask alike. */
export interface MailScope {
  /** The folders in view, or undefined for everything outside the trash. */
  folderPaths: Array<{ accountId: string; path: string }> | undefined;
  /** Each account's trash, which a view across all folders leaves out. */
  excludeFolders: string[] | undefined;
  /** The folders whose mail is a saved draft. */
  draftsFolders: Array<{ accountId: string; path: string }>;
}

/**
 * Read a list request's `mailbox` and `folder` into the folders it names.
 *
 * A role covers every account in scope, a folder is one account's own, and a
 * request naming neither reads every folder but the trash.
 */
export async function mailScopeFor(
  userId: string,
  request: { mailbox: string | null; folder: string | null; accountId?: string | undefined },
): Promise<MailScope> {
  const { mailbox, folder, accountId } = request;
  let folderPaths: MailScope["folderPaths"];

  if (mailbox) {
    const resolved = await roleFolders(userId, {
      mailbox,
      ...(accountId ? { accountId } : {}),
    });
    if (!resolved) throw new MailScopeError(`Unknown mailbox: ${mailbox}`);
    folderPaths = resolved;
  } else if (folder) {
    if (!accountId) throw new MailScopeError("A folder needs its accountId");
    folderPaths = [{ accountId, path: folder }];
  }

  const [excludeFolders, draftsFolders] = await Promise.all([
    folderPaths ? Promise.resolve(undefined) : listTrashFolders(userId, accountId),
    resolveRolePaths(userId, { role: "drafts", ...(accountId ? { accountId } : {}) }),
  ]);

  return { folderPaths, excludeFolders, draftsFolders };
}

/** Every name the user's accounts give their trash folder, for an "everything else" view. */
export async function listTrashFolders(
  userId: string,
  accountId?: string | undefined,
): Promise<string[]> {
  const accounts = await prisma.emailAccount.findMany({
    where: { userId, ...(accountId ? { id: accountId } : {}) },
    select: { specialFolders: true, cachedFolders: true },
  });
  return trashFolderNames(accounts);
}
