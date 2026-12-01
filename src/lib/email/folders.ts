import type { ImapFlow, ListResponse } from "imapflow";

/** Special-use attribute → resolved mailbox path on this account. */
export type SpecialFolders = Record<string, string | null>;

/** The attributes this module resolves, as RFC 6154 names them. */
const SPECIAL_ATTRS = ["\\Sent", "\\Drafts", "\\Trash", "\\Junk", "\\Archive", "\\All"] as const;

/**
 * What a caller may say instead of an attribute. A role name resolves through
 * the server's own flag, so a folder is never a role because of its name.
 */
const ROLE_ALIASES: Record<string, string> = {
  sent: "\\Sent",
  drafts: "\\Drafts",
  trash: "\\Trash",
  junk: "\\Junk",
  spam: "\\Junk",
  archive: "\\Archive",
  archives: "\\Archive",
  all: "\\All",
};

/** What a LIST answered: every folder, and the roles the server gave them. */
export interface DiscoveredFolders {
  /** Every selectable folder path the server listed, INBOX aside. */
  allFolders: string[];
  /** Attribute → path, for the attributes the server flagged. */
  special: SpecialFolders;
  /** Whether the LIST itself succeeded, so the folder list can be trusted. */
  listed: boolean;
}

/** A folder an APPEND can go into. */
function isAppendable(mb: ListResponse): boolean {
  const attrs = mb.flags ?? new Set<string>();
  // A \Noselect container and a \NonExistent leftover hold no message.
  return !attrs.has("\\Noselect") && !attrs.has("\\NonExistent");
}

/**
 * Read the folder list and the special-use flags from the server.
 *
 * A role comes from the flag the server sets on the folder, and from nothing
 * else. A mailbox that is merely called "Trash" is a folder of its own; the
 * folder cannot become a role because of its name.
 */
export async function discoverFolders(mailbox: ImapFlow): Promise<DiscoveredFolders> {
  const special: SpecialFolders = {
    "\\Sent": null,
    "\\Drafts": null,
    "\\Trash": null,
    "\\Junk": null,
    "\\Archive": null,
    "\\All": null,
  };
  const allFolders: string[] = [];

  let mailboxes: ListResponse[];
  try {
    mailboxes = await mailbox.list();
    if (!Array.isArray(mailboxes)) throw new Error("LIST answered nothing");
  } catch (err) {
    console.error("[email-folders] Folder list failed, so this account has no folder roles:", err);
    return { allFolders, special, listed: false };
  }

  const appendable = mailboxes.filter(isAppendable);

  // Collect all folder paths (skip INBOX and \Noselect parent folders).
  // Use mb.path (full selectable path like "INBOX/Zapx") instead of mb.name
  // (last segment only like "Zapx"). mailboxOpen() needs the full path.
  for (const mb of appendable) {
    if (mb.name.toUpperCase() === "INBOX") continue;
    allFolders.push(mb.path);
  }

  for (const attr of SPECIAL_ATTRS) {
    const flagged = appendable.find((mb) => (mb.flags ?? new Set<string>()).has(attr));
    special[attr] = flagged?.path ?? null;
  }

  return { allFolders, special, listed: true };
}

/** What an account's own rows say about its mailboxes. */
export interface FolderTarget {
  /** Special-use attribute → path, as the last sync resolved it. */
  special: SpecialFolders;
  /** Paths the last sync listed, INBOX aside. */
  folders: string[];
}

/** Read the mailbox facts off an account row. */
export function folderTargetFrom(account: {
  specialFolders?: unknown;
  cachedFolders?: unknown;
}): FolderTarget {
  return {
    special: (account.specialFolders as SpecialFolders | null) ?? {},
    folders: Array.isArray(account.cachedFolders) ? (account.cachedFolders as string[]) : [],
  };
}

/**
 * A special-use folder's path on this account, from the flags the last sync
 * read. An attribute the server does not flag has no folder.
 */
export function specialFolder(target: FolderTarget, attr: string): string | null {
  if (attr === "\\Inbox") return "INBOX";
  return target.special[attr] ?? null;
}

/**
 * The folder a caller's reference points at on this account.
 *
 * Accepts a special-use attribute (`\Sent`), a path the server listed, or a
 * role name ("Sent"), which resolves through the server's flag for that role.
 */
export function resolveFolderRef(target: FolderTarget, ref: string): string | null {
  const wanted = ref.trim();
  if (!wanted) return null;
  if (wanted.toUpperCase() === "INBOX") return "INBOX";
  if (wanted.startsWith("\\")) return specialFolder(target, canonicalAttr(wanted));

  const exact = target.folders.find((folder) => folder.toLowerCase() === wanted.toLowerCase());
  if (exact) return exact;

  const attr = ROLE_ALIASES[wanted.toLowerCase()];
  return attr ? specialFolder(target, attr) : null;
}

/** `\sent` and `\Sent` name the same attribute. */
function canonicalAttr(attr: string): string {
  const bare = attr.slice(1).toLowerCase();
  const known = SPECIAL_ATTRS.find((candidate) => candidate.slice(1).toLowerCase() === bare);
  return known ?? attr;
}

/** The folder an account archives into, or null when its server offers none. */
export function archiveFolder(target: FolderTarget): string | null {
  // Gmail unsets \Inbox for an archived message and files it in \All.
  return specialFolder(target, "\\Archive") ?? specialFolder(target, "\\All");
}

/** The trash folders of these accounts, as their servers flagged them. */
export function trashFolderNames(
  accounts: Array<{
    specialFolders?: unknown;
    cachedFolders?: unknown;
  }>,
): string[] {
  const names = new Set<string>();
  for (const account of accounts) {
    const trash = specialFolder(folderTargetFrom(account), "\\Trash");
    if (trash) names.add(trash);
  }
  return [...names];
}

/**
 * Resolve the mailbox an appended message belongs in, by special-use attribute.
 *
 * Prefers the mapping cached by the last sync. an append must not pay for a
 * LIST when the answer is already on the account row. and falls back to a live
 * LIST for accounts that have never synced.
 */
export async function resolveSpecialFolder(
  mailbox: ImapFlow,
  cachedSpecial: unknown,
  attr: "\\Sent" | "\\Drafts",
): Promise<string | null> {
  const cached = (cachedSpecial as SpecialFolders | null)?.[attr];
  if (cached) return cached;

  const { special } = await discoverFolders(mailbox);
  return special[attr] ?? null;
}
