import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mailboxCreate = vi.fn();
const mailboxRename = vi.fn();
const mailboxDelete = vi.fn();
const mailboxOpen = vi.fn();
const mailboxClose = vi.fn();
const messageDelete = vi.fn();
const connect = vi.fn();
const logout = vi.fn();

vi.mock("imapflow", () => {
  class MockImapFlow {
    connect = connect;
    logout = logout;
    mailboxCreate = mailboxCreate;
    mailboxRename = mailboxRename;
    mailboxDelete = mailboxDelete;
    mailboxOpen = mailboxOpen;
    mailboxClose = mailboxClose;
    messageDelete = messageDelete;
  }

  return { ImapFlow: MockImapFlow };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    emailMessage: { updateMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn(() => "test-password"),
}));

import { prisma } from "@/lib/db";
import {
  createMailFolder,
  renameMailFolder,
  deleteMailFolder,
  emptyMailFolder,
} from "@/lib/email/imap";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindUnique = vi.mocked(prisma.emailAccount.findUnique as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindFirst = vi.mocked(prisma.emailAccount.findFirst as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockUpdate = vi.mocked(prisma.emailAccount.update as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageUpdateMany = vi.mocked(prisma.emailMessage.updateMany as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageDeleteMany = vi.mocked(prisma.emailMessage.deleteMany as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageFindMany = vi.mocked(prisma.emailMessage.findMany as any);

function account(facts: { cachedFolders?: unknown; specialFolders?: unknown }) {
  return {
    id: "acc-1",
    email: "me@example.com",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecure: true,
    encryptedPassword: "encrypted",
    ...facts,
  };
}

/** The row connectImap reads, and the one the folder change edits. */
function givenAccount(facts: { cachedFolders?: unknown; specialFolders?: unknown }) {
  mockFindUnique.mockResolvedValue(account(facts));
  mockFindFirst.mockResolvedValue(account(facts));
}

beforeEach(() => {
  vi.clearAllMocks();
  connect.mockResolvedValue(undefined);
  logout.mockResolvedValue(undefined);
  mockUpdate.mockResolvedValue({});
  mockMessageUpdateMany.mockResolvedValue({ count: 0 });
  mockMessageDeleteMany.mockResolvedValue({ count: 0 });
  mockMessageFindMany.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMailFolder", () => {
  it("creates the folder and adds it to the account's cached list", async () => {
    givenAccount({ cachedFolders: ["Archive"], specialFolders: {} });
    mailboxCreate.mockResolvedValue({ path: "Receipts", created: true });

    const result = await createMailFolder({
      accountId: "acc-1",
      userId: "user-1",
      path: "Receipts",
    });

    expect(mailboxCreate).toHaveBeenCalledWith("Receipts");
    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc-1", userId: "user-1" } }),
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "acc-1", userId: "user-1" },
      data: { cachedFolders: ["Archive", "Receipts"], specialFolders: {} },
    });
    expect(result).toEqual({ path: "Receipts", created: true });
  });

  it("does not list a folder the server already had", async () => {
    givenAccount({ cachedFolders: ["Receipts"], specialFolders: {} });
    mailboxCreate.mockResolvedValue({ path: "Receipts", created: false });

    await createMailFolder({ accountId: "acc-1", userId: "user-1", path: "Receipts" });

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe("renameMailFolder", () => {
  it("moves the mapping, the cached list and the synced messages to the new path", async () => {
    givenAccount({ cachedFolders: ["Old", "Trash"], specialFolders: { "\\Trash": "Trash" } });
    mailboxRename.mockResolvedValue({ path: "Old", newPath: "New" });
    mockMessageUpdateMany.mockResolvedValue({ count: 4 });

    const result = await renameMailFolder({
      accountId: "acc-1",
      userId: "user-1",
      from: "Old",
      to: "New",
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "acc-1", userId: "user-1" },
      data: { cachedFolders: ["New", "Trash"], specialFolders: { "\\Trash": "Trash" } },
    });
    expect(mockMessageUpdateMany).toHaveBeenCalledWith({
      where: { accountId: "acc-1", folder: "Old" },
      data: { folder: "New" },
    });
    expect(result).toEqual({ from: "Old", to: "New", messages: 4 });
  });

  it("keeps a special-use mapping pointing at the folder it named", async () => {
    givenAccount({ cachedFolders: ["Gesendet"], specialFolders: { "\\Sent": "Gesendet" } });
    mailboxRename.mockResolvedValue({ path: "Gesendet", newPath: "Sent" });

    await renameMailFolder({ accountId: "acc-1", userId: "user-1", from: "Gesendet", to: "Sent" });

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "acc-1", userId: "user-1" },
      data: { cachedFolders: ["Sent"], specialFolders: { "\\Sent": "Sent" } },
    });
  });
});

describe("deleteMailFolder", () => {
  it("deletes the folder, its synced messages and the mapping that named it", async () => {
    givenAccount({ cachedFolders: ["Old", "Trash"], specialFolders: { "\\Archive": "Old" } });
    mailboxDelete.mockResolvedValue({ path: "Old" });
    mockMessageFindMany.mockResolvedValue([{ id: "msg-1", account: { userId: "user-1" } }]);
    mockMessageDeleteMany.mockResolvedValue({ count: 12 });

    const result = await deleteMailFolder({ accountId: "acc-1", userId: "user-1", path: "Old" });

    expect(mailboxDelete).toHaveBeenCalledWith("Old");
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "acc-1", userId: "user-1" },
      data: { cachedFolders: ["Trash"], specialFolders: { "\\Archive": null } },
    });
    expect(result).toEqual({ path: "Old", messages: 12 });
  });
});

describe("emptyMailFolder", () => {
  it("expunges the folder by closing it after the delete", async () => {
    messageDelete.mockResolvedValue(true);
    mockMessageFindMany.mockResolvedValue([{ id: "msg-1", account: { userId: "user-1" } }]);
    mockMessageDeleteMany.mockResolvedValue({ count: 9 });

    const result = await emptyMailFolder({ accountId: "acc-1", userId: "user-1", folder: "Trash" });

    expect(mailboxOpen).toHaveBeenCalledWith("Trash");
    expect(messageDelete).toHaveBeenCalledWith("1:*");
    expect(mailboxClose).toHaveBeenCalled();
    expect(mockMessageDeleteMany).toHaveBeenCalledWith({
      where: { accountId: "acc-1", folder: "Trash" },
    });
    expect(result).toEqual({ folder: "Trash", messages: 9 });
  });

  it("drops the connection even when the server refuses the delete", async () => {
    messageDelete.mockRejectedValue(new Error("Permission denied"));

    await expect(
      emptyMailFolder({ accountId: "acc-1", userId: "user-1", folder: "Trash" }),
    ).rejects.toThrow("Permission denied");
    expect(logout).toHaveBeenCalled();
    expect(mockMessageDeleteMany).not.toHaveBeenCalled();
  });
});
