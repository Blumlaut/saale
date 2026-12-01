import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Folder → the rows the database holds for it. */
const stored = new Map<string, string[]>();
/** Folder → what UIDVALIDITY the server reports when it is opened. */
const uidValidity = new Map<string, number>();
/** Folder → the path the server actually opens for it. */
const opensAs = new Map<string, string>();
/** Every search the sync ran, as the folder it asked to open. */
const searches: Array<{ folder: string; since?: unknown }> = [];

const mailboxList = [
  { path: "INBOX", name: "INBOX", flags: new Set<string>(), delimiter: "/" },
  { path: "Trash", name: "Trash", flags: new Set(["\\Trash"]), delimiter: "/" },
];

/** The mailbox the fake server has open, and the folder the sync asked for. */
let openMailbox: { path: string; uidValidity: number; requested: string } | null = null;

vi.mock("imapflow", () => {
  class MockImapFlow {
    connect = vi.fn().mockResolvedValue(undefined);
    logout = vi.fn().mockResolvedValue(undefined);
    mailboxClose = vi.fn(async () => {
      openMailbox = null;
    });
    get mailbox() {
      return openMailbox ?? false;
    }
    list = vi.fn(async () => mailboxList);
    mailboxOpen = vi.fn(async (folder: string) => {
      openMailbox = {
        path: opensAs.get(folder) ?? folder,
        uidValidity: uidValidity.get(folder) ?? 1,
        requested: folder,
      };
    });
    search = vi.fn(async (query: unknown) => {
      const since = (query as { since?: unknown }).since;
      searches.push({ folder: openMailbox?.requested ?? "", ...(since ? { since } : {}) });
      return [];
    });
    fetch() {
      return (async function* () {
        // Every message is already stored, so the pass has nothing to write.
      })();
    }
  }

  return { ImapFlow: MockImapFlow };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findUnique: vi.fn(), update: vi.fn() },
    emailMessage: {
      findMany: vi.fn(
        async (args: {
          where: { folder: string | { notIn: string[] } };
          select?: Record<string, boolean>;
        }) => {
          const wanted = args.where.folder;
          const folders =
            typeof wanted === "string"
              ? [wanted]
              : [...stored.keys()].filter((folder) => !wanted.notIn.includes(folder));
          const rows = folders.flatMap((folder) =>
            (stored.get(folder) ?? []).map((uid) => ({ uid, folder })),
          );
          return rows.map((row) => (args.select?.folder ? { folder: row.folder } : row));
        },
      ),
      createMany: vi.fn(async () => ({ count: 0 })),
      count: vi.fn(
        async (args: { where: { folder: string } }) => stored.get(args.where.folder)?.length ?? 0,
      ),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
    },
  },
}));

const deleteMessagesWithAttachments = vi.fn(async (_args: { where: Record<string, unknown> }) => 1);

vi.mock("@/lib/email/attachments", () => ({
  deleteMessagesWithAttachments: (args: { where: Record<string, unknown> }) =>
    deleteMessagesWithAttachments(args),
}));

vi.mock("@/lib/crypto", () => ({ decrypt: vi.fn(() => "test-password") }));

import { prisma } from "@/lib/db";
import { syncEmailAccount } from "@/lib/email/sync";

const account = {
  id: "acc-1",
  userId: "user-1",
  email: "me@example.com",
  imapHost: "imap.example.com",
  imapPort: 993,
  imapSecure: true,
  encryptedPassword: "encrypted",
  enabled: true,
  lastSyncedAt: new Date("2026-11-30T12:00:00.000Z"),
  cachedFolders: null,
  specialFolders: null,
  folderUidValidity: null as Record<string, string> | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  stored.clear();
  uidValidity.clear();
  opensAs.clear();
  searches.length = 0;
  openMailbox = null;
  vi.mocked(prisma.emailAccount.findUnique).mockResolvedValue(account as never);
  vi.mocked(prisma.emailAccount.update).mockResolvedValue(account as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncEmailAccount reading the server as it is", () => {
  it("re-reads a folder whose UIDVALIDITY changed, because the UIDs name other mail now", async () => {
    account.folderUidValidity = { Trash: "1" };
    uidValidity.set("Trash", 2);
    stored.set("Trash", ["14", "15"]);

    await syncEmailAccount(account.id);

    expect(deleteMessagesWithAttachments).toHaveBeenCalledWith({
      where: { accountId: account.id, folder: "Trash" },
    });
    // The folder is searched from the start, since its rows were dropped.
    const trashSearches = searches.filter((search) => search.folder === "Trash");
    expect(trashSearches[0]?.since).toBeUndefined();
    const saved = vi
      .mocked(prisma.emailAccount.update)
      .mock.calls.map((call) => call[0] as unknown as { data: Record<string, unknown> })
      .find((call) => call.data.folderUidValidity !== undefined);
    expect((saved?.data.folderUidValidity as Record<string, string>)["Trash"]).toBe("2");
  });

  it("leaves a folder alone when the server opens another mailbox under its name", async () => {
    stored.set("Trash", ["14"]);
    opensAs.set("Trash", "INBOX");

    const result = await syncEmailAccount(account.id);

    expect(result.errors).toContain("The server opened INBOX for Trash");
    expect(searches.some((search) => search.folder === "Trash")).toBe(false);
    expect(deleteMessagesWithAttachments).not.toHaveBeenCalledWith({
      where: { accountId: account.id, folder: "Trash" },
    });
  });

  it("drops the rows of a folder the server no longer lists", async () => {
    mailboxList.pop();
    stored.set("Archiv", ["3"]);

    await syncEmailAccount(account.id);

    expect(deleteMessagesWithAttachments).toHaveBeenCalledWith({
      where: { accountId: account.id, folder: "Archiv" },
    });
  });
});
