import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

vi.mock("@/lib/email/sanitize-html", () => ({
  // A body is shown as stored; the inline image rewrite is its own test.
  resolveInlineImages: vi.fn((html: string | null) => html),
  // Nothing here needs another read from the mail server.
  bodyNeedsRead: vi.fn(() => false),
}));

vi.mock("@/lib/email/imap", () => ({
  fetchMessageBody: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { fetchMessageBody } from "@/lib/email/imap";
import { bodyNeedsRead } from "@/lib/email/sanitize-html";
import { loadMailThread, listMailThreads } from "@/lib/email/threads";

const mockFetchMessageBody = vi.mocked(fetchMessageBody);

const mockQueryRaw = vi.mocked(
  prisma.$queryRaw as unknown as (statement: unknown) => Promise<unknown>,
);

/** What Prisma hands the driver: the statement and its bound values. */
interface Statement {
  values: unknown[];
}

function lastStatement(): Statement {
  return mockQueryRaw.mock.calls.at(-1)?.[0] as unknown as Statement;
}

function threadRow(overrides: Record<string, unknown> = {}) {
  return {
    key: "root@example.com",
    accountId: "acc-1",
    folder: "INBOX",
    subject: "Rechnung 42",
    participants: [
      { name: "Ada", email: "ada@example.com" },
      { name: "Bo", email: "bo@example.com" },
    ],
    messageCount: 2,
    unreadCount: 1,
    hasAttachments: true,
    isStarred: false,
    isDraft: false,
    lastIsDraft: false,
    snippet: "Anbei die Rechnung",
    lastMessageId: "msg-2",
    date: new Date("2026-02-03T10:00:00Z"),
    tags: ["invoice"],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("listMailThreads", () => {
  it("maps the newest message of each thread onto the list", async () => {
    mockQueryRaw.mockResolvedValue([threadRow()]);

    const page = await listMailThreads("user-1", { limit: 20, offset: 0 });

    expect(page).toEqual({
      threads: [
        {
          key: "root@example.com",
          accountId: "acc-1",
          folder: "INBOX",
          subject: "Rechnung 42",
          participants: [
            { name: "Ada", email: "ada@example.com" },
            { name: "Bo", email: "bo@example.com" },
          ],
          messageCount: 2,
          unreadCount: 1,
          hasAttachments: true,
          isStarred: false,
          isDraft: false,
          snippet: "Anbei die Rechnung",
          lastMessageId: "msg-2",
          lastDate: "2026-02-03T10:00:00.000Z",
          tags: ["invoice"],
        },
      ],
      hasMore: false,
    });
  });

  it("shows a thread whose newest message is a draft as a draft, whatever folder holds it", async () => {
    mockQueryRaw.mockResolvedValue([
      threadRow({ folder: "Gelöscht", lastIsDraft: true, isDraft: false }),
    ]);

    const { threads } = await listMailThreads("user-1", {
      folderPaths: [{ accountId: "acc-1", path: "Gelöscht" }],
      limit: 20,
      offset: 0,
    });

    expect(threads[0]?.isDraft).toBe(true);
  });

  it("answers hasMore from one row past the page", async () => {
    mockQueryRaw.mockResolvedValue([threadRow(), threadRow({ key: "other@example.com" })]);

    const page = await listMailThreads("user-1", { limit: 1, offset: 0 });

    expect(page.threads).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    expect(lastStatement().values).toEqual(expect.arrayContaining([2]));
  });

  it("keeps one entry per sender, in the order they first wrote", async () => {
    mockQueryRaw.mockResolvedValue([
      threadRow({
        participants: [
          { name: "Ada", email: "Ada@Example.com" },
          { name: "Bo", email: "bo@example.com" },
          { name: "Ada Lovelace", email: "ada@example.com" },
        ],
      }),
    ]);

    const { threads } = await listMailThreads("user-1", { limit: 20, offset: 0 });

    expect(threads[0]?.participants).toEqual([
      { name: "Ada", email: "Ada@Example.com" },
      { name: "Bo", email: "bo@example.com" },
    ]);
  });

  it("answers an empty page for a mailbox no account has", async () => {
    await expect(
      listMailThreads("user-1", { folderPaths: [], limit: 20, offset: 0 }),
    ).resolves.toEqual({ threads: [], hasMore: false });
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("scopes the query through the accounts the user owns", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await listMailThreads("user-1", {
      folderPaths: [{ accountId: "acc-1", path: "INBOX" }],
      draftsFolders: [{ accountId: "acc-1", path: "Drafts" }],
      search: "rechnung",
      unread: true,
      limit: 20,
      offset: 40,
    });

    const { values } = lastStatement();
    expect(values).toContain("user-1");
    expect(values).toContain("acc-1");
    expect(values).toContain("%rechnung%");
  });
});

/** A message row, as the thread query reads it. */
function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg-1",
    uid: "11",
    fromName: "Ada",
    fromEmail: "ada@example.com",
    to: '["me@example.com"]',
    cc: null,
    subject: "Rechnung 42",
    date: new Date("2026-02-01T10:00:00Z"),
    bodyPreview: "Anbei",
    bodyHtml: "<p onclick='steal()'>Anbei</p>",
    bodyText: "Anbei",
    isRead: true,
    isStarred: false,
    folder: "INBOX",
    tags: ["invoice"],
    attachments: [{ filename: "a.pdf", contentType: "application/pdf", size: 12, path: "a.pdf" }],
    accountId: "acc-1",
    ...overrides,
  };
}

describe("loadMailThread", () => {
  it("reports every message of the thread, oldest first, with the body it stored", async () => {
    mockQueryRaw.mockResolvedValue([messageRow()]);

    const messages = await loadMailThread("user-1", { key: "root@example.com" });

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      id: "msg-1",
      date: "2026-02-01T10:00:00.000Z",
      // The body was cleaned when it was stored, so reading it cleans nothing.
      bodyHtml: "<p onclick='steal()'>Anbei</p>",
      attachments: [expect.objectContaining({ filename: "a.pdf" })],
    });
    expect(lastStatement().values).toContain("user-1");
    expect(lastStatement().values).toContain("root@example.com");
  });

  it("reads a message again when its body was kept by an older build", async () => {
    mockQueryRaw.mockResolvedValue([
      messageRow({ bodyHtml: '<img src="cid:hero@example.com">', attachments: [] }),
    ]);
    vi.mocked(bodyNeedsRead).mockReturnValueOnce(true);
    mockFetchMessageBody.mockResolvedValue({
      bodyPreview: "Anbei",
      bodyHtml: '<img src="/api/files/raw?target=user&amp;path=hero.png">',
      bodyText: "Anbei",
      cc: null,
      messageId: null,
      references: null,
      attachments: [],
    });

    const messages = await loadMailThread("user-1", { key: "root@example.com" });

    expect(mockFetchMessageBody).toHaveBeenCalledWith("msg-1");
    expect(messages[0]?.bodyHtml).toContain("/api/files/raw");
  });

  it("marks the messages that sit in the account's Drafts folder", async () => {
    mockQueryRaw.mockResolvedValue([
      { ...messageRow(), id: "msg-1", folder: "Entwürfe", accountId: "acc-1" },
      { ...messageRow(), id: "msg-2", folder: "Drafts", accountId: "acc-2" },
      { ...messageRow(), id: "msg-3", folder: "INBOX", accountId: "acc-1" },
    ]);

    const messages = await loadMailThread("user-1", {
      key: "root@example.com",
      draftsFolders: [{ accountId: "acc-1", path: "Entwürfe" }],
    });

    expect(messages.map((message) => message.isDraft)).toEqual([true, false, false]);
  });

  it("marks a draft the server parked in another folder", async () => {
    mockQueryRaw.mockResolvedValue([
      { ...messageRow(), id: "msg-1", folder: "Gelöscht", isDraft: true },
    ]);

    const messages = await loadMailThread("user-1", { key: "root@example.com" });

    expect(messages.map((message) => message.isDraft)).toEqual([true]);
  });

  it("leaves the folders it is told to out of a conversation", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await loadMailThread("user-1", { key: "root@example.com", excludeFolders: ["Gelöscht"] });

    const statement = lastStatement() as unknown as { values: unknown[] };
    expect(statement.values).toContainEqual(["gelöscht"]);
  });

  it("shows only the messages the folder it was opened from holds", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await loadMailThread("user-1", {
      key: "root@example.com",
      folderPaths: [{ accountId: "acc-1", path: "Gelöscht" }],
    });

    const statement = lastStatement() as unknown as { values: unknown[]; sql?: string };
    expect(JSON.stringify(statement)).toContain("Gelöscht");
  });

  it("answers nothing for a key that belongs to nobody", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await expect(loadMailThread("user-1", { key: "nobody@example.com" })).resolves.toEqual([]);
  });
});
