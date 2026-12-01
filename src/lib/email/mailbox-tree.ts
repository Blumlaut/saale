import type {
  MailAccountMailboxes,
  MailFolderNode,
  MailRole,
  MailUnifiedMailbox,
  MailboxSelection,
} from "@/types/mail";

/** The roles the folder pane gathers across accounts, in the order it shows them. */
export const MAIL_ROLES: MailRole[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

const ROLE_LABELS: Record<MailRole, string> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sent: "Sent",
  archive: "Archives",
  junk: "Junk",
  trash: "Trash",
};

export function roleLabel(role: MailRole): string {
  return ROLE_LABELS[role];
}

/** Whether a role maps onto one of the special-use attributes IMAP reports. */
export const ROLE_ATTRIBUTES: Record<MailRole, string> = {
  inbox: "\\Inbox",
  drafts: "\\Drafts",
  sent: "\\Sent",
  archive: "\\Archive",
  junk: "\\Junk",
  trash: "\\Trash",
};

/** The separator a server joins its folder paths with, guessed from the paths it listed. */
export function folderDelimiter(paths: string[]): string {
  if (paths.some((path) => path.includes("/"))) return "/";
  if (paths.some((path) => path.includes("."))) return ".";
  return "/";
}

/** The last segment of a path: "INBOX/Steuer" → "Steuer". */
export function folderLabel(path: string, delimiter?: string): string {
  const separator = delimiter ?? folderDelimiter([path]);
  const parts = path.split(separator).filter(Boolean);
  return parts.at(-1) ?? path;
}

/** What a folder is called whatever account it belongs to. */
export const INBOX_LABEL = "Inbox";

/**
 * Nest an account's folders at their separator, INBOX first.
 *
 * A server path is a chain of container names ("INBOX" + "Steuer"), and a
 * container the server lists no message for still has to appear so its children
 * hang off something.
 */
export function nestFolders(
  folders: Array<{ path: string; total: number; unread: number }>,
): MailFolderNode[] {
  const paths = folders.map((folder) => folder.path);
  const delimiter = folderDelimiter(paths);
  const counts = new Map(folders.map((folder) => [folder.path, folder]));
  const roots: MailFolderNode[] = [];
  const nodes = new Map<string, MailFolderNode>();

  const ensure = (path: string): MailFolderNode => {
    const existing = nodes.get(path);
    if (existing) return existing;

    const segments = path.split(delimiter).filter(Boolean);
    const node: MailFolderNode = {
      path,
      name: path.toUpperCase() === "INBOX" ? INBOX_LABEL : (segments.at(-1) ?? path),
      depth: Math.max(segments.length - 1, 0),
      total: counts.get(path)?.total ?? 0,
      unread: counts.get(path)?.unread ?? 0,
      children: [],
    };
    nodes.set(path, node);

    const parentPath = segments.slice(0, -1).join(delimiter);
    if (parentPath) ensure(parentPath).children.push(node);
    else roots.push(node);
    return node;
  };

  for (const folder of folders) ensure(folder.path);

  const byName = (a: MailFolderNode, b: MailFolderNode) =>
    a.path.toUpperCase() === "INBOX"
      ? -1
      : b.path.toUpperCase() === "INBOX"
        ? 1
        : a.name.localeCompare(b.name);

  const sort = (list: MailFolderNode[]) => {
    list.sort(byName);
    for (const node of list) sort(node.children);
  };
  sort(roots);
  return roots;
}

/** Every folder of a tree, parents before their children. */
export function flattenFolders(nodes: MailFolderNode[]): MailFolderNode[] {
  return nodes.flatMap((node) => [node, ...flattenFolders(node.children)]);
}

/**
 * Gather each role across the accounts that hold it.
 *
 * A role is one folder per account at most, and the pane shows the sum so
 * "Inbox" reads as every account's inbox.
 */
export function buildUnified(accounts: MailAccountMailboxes[]): MailUnifiedMailbox[] {
  const unified: MailUnifiedMailbox[] = [];

  for (const role of MAIL_ROLES) {
    const members: MailUnifiedMailbox["members"] = [];
    let total = 0;
    let unread = 0;

    for (const account of accounts) {
      const path = account.special[role];
      if (!path) continue;
      const folder = flattenFolders(account.folders).find((node) => node.path === path);
      members.push({ accountId: account.id, path });
      total += folder?.total ?? 0;
      unread += folder?.unread ?? 0;
    }

    if (members.length > 0) unified.push({ role, total, unread, members });
  }
  return unified;
}

/** What a selection is called in the list header. */
export function selectionLabel(selection: MailboxSelection | null): string {
  if (!selection) return roleLabel("inbox");
  if (selection.kind === "unified") return roleLabel(selection.role);
  return folderLabel(selection.path);
}

/** Whether two selections point at the same mailbox. */
export function sameSelection(a: MailboxSelection | null, b: MailboxSelection | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "unified" && b.kind === "unified") return a.role === b.role;
  if (a.kind === "folder" && b.kind === "folder") {
    return a.accountId === b.accountId && a.path === b.path;
  }
  return false;
}
