import { describe, it, expect } from "vitest";
import {
  buildUnified,
  flattenFolders,
  folderDelimiter,
  folderLabel,
  nestFolders,
  sameSelection,
  selectionLabel,
} from "@/lib/email/mailbox-tree";
import type { MailAccountMailboxes, MailFolderNode, MailRole } from "@/types/mail";

/** An account row with the folder counts a sync would have reported. */
function account(
  id: string,
  special: Partial<Record<MailRole, string | null>>,
  folders: Array<{ path: string; total: number; unread: number }>,
): MailAccountMailboxes {
  return {
    id,
    email: `${id}@example.com`,
    lastSyncedAt: null,
    lastSyncError: null,
    special: {
      inbox: "INBOX",
      drafts: null,
      sent: null,
      archive: null,
      junk: null,
      trash: null,
      ...special,
    },
    folders: nestFolders(folders),
    total: folders.reduce((sum, folder) => sum + folder.total, 0),
    unread: folders.reduce((sum, folder) => sum + folder.unread, 0),
  };
}

describe("folderDelimiter", () => {
  it("reads the separator the server joined its paths with", () => {
    expect(folderDelimiter(["INBOX", "INBOX/Steuer"])).toBe("/");
    expect(folderDelimiter(["INBOX", "INBOX.Steuer"])).toBe(".");
    expect(folderDelimiter(["INBOX"])).toBe("/");
  });
});

describe("folderLabel", () => {
  it("names a folder by its last segment whatever the separator", () => {
    expect(folderLabel("INBOX/Steuer/2024")).toBe("2024");
    expect(folderLabel("INBOX.Steuer")).toBe("Steuer");
    expect(folderLabel("Sent")).toBe("Sent");
  });
});

describe("nestFolders", () => {
  it("nests sub-folders under the container the server pathed them through", () => {
    const tree = nestFolders([
      { path: "INBOX", total: 12, unread: 2 },
      { path: "INBOX/Work", total: 4, unread: 1 },
      { path: "INBOX/Work/Old", total: 1, unread: 0 },
      { path: "Sent", total: 3, unread: 0 },
    ]);

    expect(tree.map((node) => node.name)).toEqual(["Inbox", "Sent"]);
    const inbox = tree[0] as MailFolderNode;
    expect(inbox.total).toBe(12);
    expect(inbox.children.map((child) => child.name)).toEqual(["Work"]);
    expect(inbox.children[0]?.children.map((child) => child.name)).toEqual(["Old"]);
    expect(inbox.children[0]?.children[0]?.depth).toBe(2);
  });

  it("keeps a container that holds no messages so its children have a parent", () => {
    const tree = nestFolders([{ path: "Archive/2024", total: 5, unread: 0 }]);
    expect(tree.map((node) => node.path)).toEqual(["Archive"]);
    expect(tree[0]?.total).toBe(0);
    expect(tree[0]?.children[0]?.path).toBe("Archive/2024");
  });
});

describe("buildUnified", () => {
  it("sums a role over the accounts that keep it, and skips the ones that do not", () => {
    const first = account("first", { sent: "INBOX/Sent", drafts: "INBOX/Drafts" }, [
      { path: "INBOX", total: 10, unread: 3 },
      { path: "INBOX/Sent", total: 2, unread: 0 },
      { path: "INBOX/Drafts", total: 1, unread: 0 },
    ]);
    const second = account("second", { sent: "Sent" }, [
      { path: "INBOX", total: 4, unread: 1 },
      { path: "Sent", total: 7, unread: 0 },
    ]);

    const unified = buildUnified([first, second]);
    const inbox = unified.find((entry) => entry.role === "inbox");
    const sent = unified.find((entry) => entry.role === "sent");
    const drafts = unified.find((entry) => entry.role === "drafts");

    expect(inbox).toMatchObject({ total: 14, unread: 4 });
    expect(inbox?.members).toEqual([
      { accountId: "first", path: "INBOX" },
      { accountId: "second", path: "INBOX" },
    ]);
    expect(sent).toMatchObject({ total: 9, unread: 0 });
    expect(sent?.members.map((member) => member.path)).toEqual(["INBOX/Sent", "Sent"]);
    expect(drafts).toMatchObject({ total: 1 });
    // No account keeps a junk folder, so the pane has no Junk row.
    expect(unified.some((entry) => entry.role === "junk")).toBe(false);
  });
});

describe("selection", () => {
  it("labels a role and an exact folder the same way the pane does", () => {
    expect(selectionLabel({ kind: "unified", role: "sent" })).toBe("Sent");
    expect(selectionLabel({ kind: "folder", accountId: "a", path: "INBOX/Steuer" })).toBe("Steuer");
    expect(selectionLabel(null)).toBe("Inbox");
  });

  it("tells two folders of different accounts apart", () => {
    const one = { kind: "folder" as const, accountId: "a", path: "INBOX/Steuer" };
    const other = { kind: "folder" as const, accountId: "b", path: "INBOX/Steuer" };
    expect(sameSelection(one, one)).toBe(true);
    expect(sameSelection(one, other)).toBe(false);
    expect(
      sameSelection({ kind: "unified", role: "inbox" }, { kind: "unified", role: "inbox" }),
    ).toBe(true);
    expect(sameSelection(null, null)).toBe(true);
  });
});

describe("flattenFolders", () => {
  it("lists parents before their children", () => {
    const tree = nestFolders([
      { path: "INBOX", total: 1, unread: 0 },
      { path: "INBOX/Work", total: 1, unread: 0 },
      { path: "Sent", total: 1, unread: 0 },
    ]);
    expect(flattenFolders(tree).map((node) => node.path)).toEqual(["INBOX", "INBOX/Work", "Sent"]);
  });
});
