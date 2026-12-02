import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findMany: vi.fn() },
    emailMessage: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import {
  MailScopeError,
  listTrashFolders,
  listUserMailboxes,
  mailScopeFor,
  resolveRolePaths,
  roleFolders,
} from "@/lib/email/mailboxes";

const mockFindMany = vi.mocked(prisma.emailAccount.findMany);
const mockGroupBy = vi.mocked(prisma.emailMessage.groupBy);
const mockQueryRaw = vi.mocked(
  prisma.$queryRaw as unknown as (statement: unknown) => Promise<unknown>,
);

/** A server that spells its folders in English, slash-delimited. */
const slashServer = {
  id: "acc-1",
  email: "one@example.com",
  lastSyncedAt: new Date("2026-02-01T09:00:00Z"),
  lastSyncError: null,
  cachedFolders: ["Sent", "Drafts", "Trash", "Projects"],
  specialFolders: { "\\Sent": "Sent", "\\Drafts": "Drafts", "\\Trash": "Trash" },
};

/** A dot-delimited server that keeps everything under INBOX and has no drafts folder. */
const dotServer = {
  id: "acc-2",
  email: "two@example.com",
  lastSyncedAt: null,
  lastSyncError: "Connection error: Invalid login",
  cachedFolders: ["INBOX.Sent", "INBOX.Trash"],
  specialFolders: { "\\Sent": "INBOX.Sent", "\\Trash": "INBOX.Trash" },
};

function counts(rows: Array<{ accountId: string; folder: string; count: number }>) {
  return rows.map((row) => ({
    accountId: row.accountId,
    folder: row.folder,
    _count: { _all: row.count },
  }));
}

function mockCounts() {
  mockGroupBy.mockResolvedValueOnce(
    counts([
      { accountId: "acc-1", folder: "INBOX", count: 4 },
      { accountId: "acc-1", folder: "Sent", count: 2 },
      { accountId: "acc-2", folder: "INBOX", count: 5 },
      { accountId: "acc-2", folder: "INBOX.Sent", count: 3 },
    ]) as never,
  );
  mockGroupBy.mockResolvedValueOnce(
    counts([
      { accountId: "acc-1", folder: "INBOX", count: 1 },
      { accountId: "acc-2", folder: "INBOX.Sent", count: 2 },
    ]) as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockQueryRaw.mockResolvedValue([
    { name: "invoice", count: 5 },
    { name: "todo", count: 2 },
  ]);
});

describe("listUserMailboxes", () => {
  it("nests each account's folders and counts them", async () => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
    mockCounts();

    const result = await listUserMailboxes("user-1");

    expect(result.accounts.map((account) => account.id)).toEqual(["acc-1", "acc-2"]);
    // INBOX first, then the server's own folders; one that holds rows but is
    // not cached is listed too.
    expect(result.accounts[0]?.folders.map((node) => node.path)).toEqual([
      "INBOX",
      "Drafts",
      "Projects",
      "Sent",
      "Trash",
    ]);
    expect(result.accounts[0]?.total).toBe(6);
    expect(result.accounts[0]?.unread).toBe(1);
    expect(result.accounts[0]?.folders[0]).toMatchObject({ total: 4, unread: 1 });
  });

  it("hangs a dot-delimited server's mailboxes under INBOX", async () => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
    mockCounts();

    const result = await listUserMailboxes("user-1");
    const inbox = result.accounts[1]?.folders[0];

    expect(inbox?.path).toBe("INBOX");
    expect(inbox?.total).toBe(5);
    expect(inbox?.children.map((child) => [child.path, child.total])).toEqual([
      ["INBOX.Sent", 3],
      ["INBOX.Trash", 0],
    ]);
    expect(result.accounts[1]?.total).toBe(8);
  });

  it("resolves every role against the account's own server", async () => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
    mockCounts();

    const [slash, dot] = (await listUserMailboxes("user-1")).accounts;

    expect(slash?.special).toEqual({
      inbox: "INBOX",
      drafts: "Drafts",
      sent: "Sent",
      archive: null,
      junk: null,
      trash: "Trash",
    });
    expect(dot?.special).toMatchObject({ sent: "INBOX.Sent", drafts: null, trash: "INBOX.Trash" });
  });

  it("gathers a role across the accounts that hold it", async () => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
    mockCounts();

    const { unified } = await listUserMailboxes("user-1");

    expect(unified).toContainEqual({
      role: "inbox",
      total: 9,
      unread: 1,
      members: [
        { accountId: "acc-1", path: "INBOX" },
        { accountId: "acc-2", path: "INBOX" },
      ],
    });
    expect(unified).toContainEqual({
      role: "sent",
      total: 5,
      unread: 2,
      members: [
        { accountId: "acc-1", path: "Sent" },
        { accountId: "acc-2", path: "INBOX.Sent" },
      ],
    });
    expect(unified.find((mailbox) => mailbox.role === "drafts")?.members).toEqual([
      { accountId: "acc-1", path: "Drafts" },
    ]);
  });

  it("counts the tags of the user's own mail only", async () => {
    mockFindMany.mockResolvedValue([slashServer] as never);
    mockCounts();

    const { tags } = await listUserMailboxes("user-1");
    const statement = mockQueryRaw.mock.calls[0]?.[0] as unknown as { values: unknown[] };

    expect(tags).toEqual([
      { name: "invoice", count: 5 },
      { name: "todo", count: 2 },
    ]);
    expect(statement.values).toContain("user-1");
  });

  it("carries the last sync failure so a broken account is visible", async () => {
    mockFindMany.mockResolvedValue([dotServer] as never);
    mockCounts();

    const { accounts } = await listUserMailboxes("user-1");

    expect(accounts[0]).toMatchObject({
      email: "two@example.com",
      lastSyncedAt: null,
      lastSyncError: "Connection error: Invalid login",
    });
  });

  it("scopes both counts through the accounts the user owns", async () => {
    mockFindMany.mockResolvedValue([] as never);
    mockCounts();

    await listUserMailboxes("user-1");

    expect(mockGroupBy).toHaveBeenCalledTimes(2);
    expect(mockGroupBy.mock.calls[0]?.[0]?.where).toEqual({ account: { userId: "user-1" } });
    expect(mockGroupBy.mock.calls[1]?.[0]?.where).toEqual({
      account: { userId: "user-1" },
      isRead: false,
    });
  });
});

describe("resolveRolePaths", () => {
  beforeEach(() => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
  });

  it("names each server's own folder for a role", async () => {
    await expect(resolveRolePaths("user-1", { role: "sent" })).resolves.toEqual([
      { accountId: "acc-1", path: "Sent" },
      { accountId: "acc-2", path: "INBOX.Sent" },
    ]);
    await expect(resolveRolePaths("user-1", { role: "trash" })).resolves.toEqual([
      { accountId: "acc-1", path: "Trash" },
      { accountId: "acc-2", path: "INBOX.Trash" },
    ]);
  });

  it("answers INBOX without asking a server", async () => {
    await expect(resolveRolePaths("user-1", { role: "inbox" })).resolves.toEqual([
      { accountId: "acc-1", path: "INBOX" },
      { accountId: "acc-2", path: "INBOX" },
    ]);
  });

  it("leaves out an account whose server has no such folder", async () => {
    await expect(resolveRolePaths("user-1", { role: "drafts" })).resolves.toEqual([
      { accountId: "acc-1", path: "Drafts" },
    ]);
    await expect(resolveRolePaths("user-1", { role: "junk" })).resolves.toEqual([]);
  });

  it("stays on one account when it is asked for", async () => {
    await resolveRolePaths("user-1", { role: "sent", accountId: "acc-2" });

    expect(mockFindMany.mock.calls[0]?.[0]?.where).toEqual({ userId: "user-1", id: "acc-2" });
  });
});

describe("roleFolders", () => {
  beforeEach(() => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
  });

  it("answers the folders a mailbox query parameter names", async () => {
    await expect(roleFolders("user-1", { mailbox: "sent" })).resolves.toEqual([
      { accountId: "acc-1", path: "Sent" },
      { accountId: "acc-2", path: "INBOX.Sent" },
    ]);
  });

  it("answers nothing for an account whose server has no such folder", async () => {
    await expect(roleFolders("user-1", { mailbox: "junk" })).resolves.toEqual([]);
  });

  it("answers null for a name that is no mailbox", async () => {
    await expect(roleFolders("user-1", { mailbox: "inboxx" })).resolves.toBeNull();
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("mailScopeFor", () => {
  beforeEach(() => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);
  });

  it("reads a mailbox across the accounts that have it", async () => {
    await expect(mailScopeFor("user-1", { mailbox: "trash", folder: null })).resolves.toEqual({
      folderPaths: [
        { accountId: "acc-1", path: "Trash" },
        { accountId: "acc-2", path: "INBOX.Trash" },
      ],
      excludeFolders: undefined,
      draftsFolders: [{ accountId: "acc-1", path: "Drafts" }],
    });
  });

  it("reads one account's own folder", async () => {
    await expect(
      mailScopeFor("user-1", { mailbox: null, folder: "Projekte", accountId: "acc-1" }),
    ).resolves.toMatchObject({
      folderPaths: [{ accountId: "acc-1", path: "Projekte" }],
      excludeFolders: undefined,
    });
  });

  it("leaves each account's trash out of a view over every folder", async () => {
    await expect(mailScopeFor("user-1", { mailbox: null, folder: null })).resolves.toMatchObject({
      folderPaths: undefined,
      excludeFolders: ["Trash", "INBOX.Trash"],
    });
  });

  it("refuses a mailbox no account has", async () => {
    await expect(
      mailScopeFor("user-1", { mailbox: "inboxx", folder: null }),
    ).rejects.toBeInstanceOf(MailScopeError);
  });

  it("refuses a folder with no account to read it from", async () => {
    await expect(mailScopeFor("user-1", { mailbox: null, folder: "INBOX" })).rejects.toThrow(
      "A folder needs its accountId",
    );
  });
});

describe("listTrashFolders", () => {
  it("names each account's trash the way its server does", async () => {
    mockFindMany.mockResolvedValue([slashServer, dotServer] as never);

    await expect(listTrashFolders("user-1")).resolves.toEqual(["Trash", "INBOX.Trash"]);
  });
});
