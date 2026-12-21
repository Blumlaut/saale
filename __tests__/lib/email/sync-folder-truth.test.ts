import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Folder → the rows the database holds for it. */
const stored = new Map<string, string[]>();
/** Folder → UIDs whose stored draft flag is still unknown. */
const unknownFlags = new Map<string, string[]>();
/** Folder → messages the fake server holds that the store has not read yet. */
const unread = new Map<string, Array<{ uid: number; flags: string[] }>>();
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
    search = vi.fn(async (query: unknown, options?: { uid?: boolean }) => {
      const folder = openMailbox?.requested ?? "";
      const since = (query as { since?: unknown }).since;
      searches.push({ folder, ...(since ? { since } : {}) });
      // The incremental pass reports nothing new; the UID listing names what the
      // store is missing.
      return options?.uid ? (unread.get(folder) ?? []).map((message) => message.uid) : [];
    });
    fetch(uids: number[]) {
      const folder = openMailbox?.requested ?? "";
      const held = (unread.get(folder) ?? []).filter((message) => uids.includes(message.uid));
      return (async function* () {
        for (const message of held) {
          yield {
            uid: message.uid,
            envelope: {
              from: [{ name: "Eric", address: "me@example.com" }],
              to: [{ address: "someone@example.com" }],
              subject: "AW: Bewerbung",
              date: new Date("2026-12-01T07:59:22.000Z"),
            },
            flags: new Set(message.flags),
          };
        }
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
          if ("isDraft" in args.where && args.where.isDraft === null) {
            const folder = typeof wanted === "string" ? wanted : "";
            return (unknownFlags.get(folder) ?? []).map((uid) => ({ uid }));
          }
          const rows = folders.flatMap((folder) =>
            (stored.get(folder) ?? []).map((uid) => ({
              uid,
              folder,
              createdAt: new Date(0),
            })),
          );
          return rows.map((row) => (args.select?.folder ? { folder: row.folder } : row));
        },
      ),
      createMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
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
  unread.clear();
  unknownFlags.clear();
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

  it("stores the draft a message carries, wherever the server keeps it", async () => {
    mailboxList.push({
      path: "Gelöscht",
      name: "Gelöscht",
      flags: new Set(["\\Trash"]),
      delimiter: "/",
    });
    unread.set("Gelöscht", [{ uid: 1, flags: ["\\Seen", "\\Draft"] }]);

    await syncEmailAccount(account.id);

    const rows = vi
      .mocked(prisma.emailMessage.createMany)
      .mock.calls.flatMap(
        (call) => (call[0] as unknown as { data: Array<Record<string, unknown>> }).data,
      );
    expect(rows.map((row) => [row.folder, row.isDraft])).toEqual([["Gelöscht", true]]);
  });

  it("reads the flags of a row stored before the draft flag was kept", async () => {
    stored.set("INBOX", ["5"]);
    unknownFlags.set("INBOX", ["5"]);
    unread.set("INBOX", [{ uid: 5, flags: ["\\Seen", "\\Draft"] }]);

    await syncEmailAccount(account.id);

    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { accountId: account.id, folder: "INBOX", uid: "5" },
      data: { isDraft: true },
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
