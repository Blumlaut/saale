import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** The folder the fake server has open. */
const openMailbox = { current: "INBOX" };

/** A message as the fake server holds it. */
interface ServerMessage {
  uid: number;
  subject: string;
  /** Whether the incremental `SINCE` search still matches it. */
  inSince: boolean;
  headers?: Buffer;
}

/** Folder → messages, as the fake server holds them. */
const serverMessages = new Map<string, ServerMessage[]>();
/** Folder → the error its full UID listing raises. */
const uidSearchFailures = new Map<string, Error>();
/** Folders whose full UID listing the server refuses (`false` from imapflow). */
const uidSearchRefusals = new Set<string>();
/** The UID lists each `fetch` was asked for, in order. */
const fetchCalls: number[][] = [];

const mailboxList: Array<{ path: string; name: string; flags: Set<string>; specialUse?: string }> =
  [];

vi.mock("imapflow", () => {
  class MockImapFlow {
    connect = vi.fn().mockResolvedValue(undefined);
    logout = vi.fn().mockResolvedValue(undefined);
    mailboxClose = vi.fn().mockResolvedValue(undefined);
    mailboxOpen = vi.fn(async (folder: string) => {
      openMailbox.current = folder;
    });
    list = vi.fn(async () => mailboxList);

    search = vi.fn(async (_query: unknown, options?: { uid?: boolean }) => {
      const messages = serverMessages.get(openMailbox.current) ?? [];
      if (!options?.uid) {
        // The incremental pass: only what arrived after the last run.
        return messages.filter((m) => m.inSince).map((m) => m.uid);
      }
      const failure = uidSearchFailures.get(openMailbox.current);
      if (failure) throw failure;
      if (uidSearchRefusals.has(openMailbox.current)) return false;
      return messages.map((m) => m.uid);
    });

    fetch(uids: number[], _query: unknown, _options?: { uid?: boolean }) {
      fetchCalls.push(uids);
      const messages = serverMessages.get(openMailbox.current) ?? [];
      const matched = messages.filter((m) => uids.includes(m.uid));
      return (async function* () {
        for (const message of matched) {
          yield {
            uid: message.uid,
            envelope: {
              from: [{ name: "Sender", address: "alice@example.com" }],
              to: [{ address: "me@example.com" }],
              subject: message.subject,
              date: new Date("2026-10-08T09:00:00.000Z"),
            },
            flags: new Set<string>(),
            ...(message.headers ? { headers: message.headers } : {}),
          };
        }
      })();
    }
  }

  return { ImapFlow: MockImapFlow };
});

/** A row the database holds, as the sync wrote it. */
interface StoredRow {
  uid: string;
  id: string;
  messageId: string | null;
  references: string | null;
  createdAt: Date;
}

/** Folder → uid → row, the local half of the reconcile. */
const stored = new Map<string, Map<string, StoredRow>>();

function storeRows(
  folder: string,
  rows: Array<{ uid: string; id: string; createdAt?: Date }>,
): void {
  const byUid = stored.get(folder) ?? new Map<string, StoredRow>();
  for (const row of rows) {
    byUid.set(row.uid, {
      uid: row.uid,
      id: row.id,
      messageId: null,
      references: null,
      createdAt: row.createdAt ?? new Date(0),
    });
  }
  stored.set(folder, byUid);
}

function storedUids(folder: string): string[] {
  return [...(stored.get(folder)?.keys() ?? [])];
}

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findUnique: vi.fn(), update: vi.fn() },
    emailMessage: {
      findMany: vi.fn(
        async (args: {
          where: { folder: string; uid?: { in: string[] }; isDraft?: boolean | null };
          select?: Record<string, boolean>;
        }) => {
          // The draft-flag backfill asks for rows it does not know yet.
          if (args.where.isDraft === null) return [];
          const rows = [...(stored.get(args.where.folder)?.values() ?? [])];
          const wanted = args.where.uid?.in;
          const matched = wanted ? rows.filter((row) => wanted.includes(row.uid)) : rows;
          return matched.map((row) =>
            args.select?.id ? { ...row } : { uid: row.uid, createdAt: row.createdAt },
          );
        },
      ),
      createMany: vi.fn(async (args: { data: Array<Record<string, unknown>> }) => {
        for (const row of args.data) {
          const folder = row.folder as string;
          const uid = row.uid as string;
          const byUid = stored.get(folder) ?? new Map<string, StoredRow>();
          byUid.set(uid, {
            uid,
            id: `msg-${folder}-${uid}`,
            messageId: (row.messageId as string | null) ?? null,
            references: (row.references as string | null) ?? null,
            createdAt: new Date(0),
          });
          stored.set(folder, byUid);
        }
        return { count: args.data.length };
      }),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => args.data),
      count: vi.fn(
        async (args: { where: { folder: string } }) => stored.get(args.where.folder)?.size ?? 0,
      ),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

const deleteMessagesWithAttachments = vi.fn(async (_args: unknown) => 1);

vi.mock("@/lib/email/attachments", () => ({
  deleteMessagesWithAttachments: (args: unknown) => deleteMessagesWithAttachments(args),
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
  lastSyncedAt: null,
  cachedFolders: null,
  specialFolders: null,
};

/** The rows `createMany` was given, across every folder. */
function createdRows(): Array<Record<string, unknown>> {
  return vi
    .mocked(prisma.emailMessage.createMany)
    .mock.calls.flatMap(
      (call) => (call[0]! as unknown as { data: Array<Record<string, unknown>> }).data,
    );
}

beforeEach(() => {
  vi.clearAllMocks();
  serverMessages.clear();
  uidSearchFailures.clear();
  uidSearchRefusals.clear();
  fetchCalls.length = 0;
  stored.clear();
  mailboxList.length = 0;
  vi.mocked(prisma.emailAccount.findUnique).mockResolvedValue(account as never);
  vi.mocked(prisma.emailAccount.update).mockResolvedValue(account as never);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncEmailAccount reconciling a folder against its UID list", () => {
  it("adds a message the server holds and the incremental pass never saw", async () => {
    // UID 7 was filed by another client, so it predates the incremental window.
    serverMessages.set("INBOX", [
      { uid: 5, subject: "Invoice", inSince: true },
      {
        uid: 7,
        subject: "Filed from the phone",
        inSince: false,
        headers: Buffer.from(
          "Message-ID: <filed@example.com>\r\nReferences: <root@example.com> <filed@example.com>\r\n",
        ),
      },
    ]);
    storeRows("INBOX", [{ uid: "5", id: "msg-5" }]);

    const result = await syncEmailAccount("acc-1");

    expect(createdRows()).toEqual([
      expect.objectContaining({
        folder: "INBOX",
        uid: "7",
        subject: "Filed from the phone",
        messageId: "<filed@example.com>",
        references: "<root@example.com> <filed@example.com>",
      }),
    ]);
    expect(storedUids("INBOX")).toEqual(["5", "7"]);
    expect(result).toMatchObject({ newMessages: 1, errors: [] });
    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
  });

  it("drops the row of a message the folder no longer holds", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: true }]);
    storeRows("INBOX", [
      { uid: "5", id: "msg-5" },
      { uid: "9", id: "msg-9" },
    ]);

    await syncEmailAccount("acc-1");

    expect(deleteMessagesWithAttachments).toHaveBeenCalledWith({
      where: {
        accountId: "acc-1",
        folder: "INBOX",
        uid: { in: ["9"] },
        createdAt: { lt: expect.any(Date) },
        NOT: { uid: { startsWith: "draft:" } },
      },
    });
  });

  it("keeps a draft the server answered for after the UID snapshot", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: true }]);
    storeRows("INBOX", [
      { uid: "5", id: "msg-5" },
      // A draft saved while the sweep ran: its UID was not in the snapshot.
      { uid: "11", id: "msg-11", createdAt: new Date(Date.now() + 60_000) },
    ]);

    await syncEmailAccount("acc-1");

    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
  });

  it("keeps a draft whose UID is still our placeholder", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: true }]);
    storeRows("INBOX", [
      { uid: "5", id: "msg-5" },
      { uid: "draft:abc", id: "msg-draft" },
    ]);

    await syncEmailAccount("acc-1");

    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
  });

  it("keeps the folder's rows when the UID listing fails", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: true }]);
    storeRows("INBOX", [
      { uid: "5", id: "msg-5" },
      { uid: "9", id: "msg-9" },
    ]);
    uidSearchFailures.set("INBOX", new Error("Invalid search"));

    const result = await syncEmailAccount("acc-1");

    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
    expect(result.errors).toEqual([expect.stringContaining("Failed to sync folder INBOX")]);
  });

  it("keeps the folder's rows when the server refuses the UID listing", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: true }]);
    storeRows("INBOX", [{ uid: "9", id: "msg-9" }]);
    uidSearchRefusals.add("INBOX");

    await syncEmailAccount("acc-1");

    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("UID search gave no list, keeping its rows"),
    );
  });

  it("reads at most 200 missing messages per folder per run", async () => {
    serverMessages.set(
      "INBOX",
      Array.from({ length: 250 }, (_, i) => ({ uid: i + 1, subject: `Mail ${i}`, inSince: false })),
    );

    await syncEmailAccount("acc-1");

    // One fetch for the reconcile pass, capped; the incremental pass found nothing.
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toHaveLength(200);
    expect(createdRows()).toHaveLength(200);
  });

  it("leaves a folder that is already in step alone", async () => {
    serverMessages.set("INBOX", [{ uid: 5, subject: "Invoice", inSince: false }]);
    storeRows("INBOX", [{ uid: "5", id: "msg-5" }]);

    const result = await syncEmailAccount("acc-1");

    expect(fetchCalls).toEqual([]);
    expect(createdRows()).toEqual([]);
    expect(deleteMessagesWithAttachments).not.toHaveBeenCalled();
    expect(result).toMatchObject({ newMessages: 0, errors: [] });
  });
});
