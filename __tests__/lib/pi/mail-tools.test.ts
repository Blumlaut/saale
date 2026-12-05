// Set env before importing crypto module
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma
vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    emailMessage: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      create: vi.fn(),
    },
  },
}));

// Mock crypto
vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((input: string) => `decrypted:${input}`),
}));

// Mock email modules
vi.mock("@/lib/email/send-mail", () => ({
  sendMailForAccount: vi.fn().mockResolvedValue({ messageId: "msg-123", sentFolder: "Sent" }),
}));

vi.mock("@/lib/email/sync", () => ({
  syncEmailAccount: vi.fn().mockResolvedValue({
    newMessages: 0,
    updatedMessages: 0,
    errors: [],
  }),
  refreshEmailAccount: vi.fn().mockResolvedValue({
    newMessages: 0,
    updatedMessages: 0,
    errors: [],
  }),
}));

vi.mock("@/lib/email/auto-sync", () => ({
  setEmailAccountEnabled: vi.fn(),
}));

vi.mock("@/lib/email/imap", () => ({
  fetchMessageBody: vi.fn().mockResolvedValue(null),
  fetchMessageHeaders: vi.fn().mockResolvedValue(null),
  moveMessage: vi.fn().mockResolvedValue({ moved: true, uid: "77" }),
  deleteMessage: vi.fn().mockResolvedValue(undefined),
  syncMessageFlags: vi.fn().mockResolvedValue(undefined),
  appendToFolder: vi.fn(),
  createMailFolder: vi.fn(),
  renameMailFolder: vi.fn(),
  deleteMailFolder: vi.fn(),
  emptyMailFolder: vi.fn(),
  saveMessageAttachments: vi.fn(),
}));

vi.mock("@/lib/email/compose", () => ({
  composeMessage: vi.fn().mockResolvedValue({
    messageId: "<draft-1@example.com>",
    raw: Buffer.from("From: me@example.com\r\nSubject: hi\r\n\r\nbody"),
    date: new Date("2026-10-08T12:00:00.000Z"),
    mailOptions: {},
  }),
}));

vi.mock("@/lib/email/threading", () => ({ replyHeadersFor: vi.fn() }));

vi.mock("@/lib/search/sources", () => ({ searchMail: vi.fn() }));

// Import mocks for assertions
import * as db from "@/lib/db";
import { searchMail } from "@/lib/search/sources";
import {
  fetchMessageBody,
  fetchMessageHeaders,
  moveMessage,
  deleteMessage,
  appendToFolder,
  createMailFolder,
  renameMailFolder,
  deleteMailFolder,
  emptyMailFolder,
  saveMessageAttachments,
} from "@/lib/email/imap";
import { composeMessage } from "@/lib/email/compose";
import { replyHeadersFor } from "@/lib/email/threading";
import { sendMailForAccount } from "@/lib/email/send-mail";
import { syncEmailAccount, refreshEmailAccount } from "@/lib/email/sync";
import { setEmailAccountEnabled } from "@/lib/email/auto-sync";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockEmailAccount = db.prisma.emailAccount as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockEmailMessage = db.prisma.emailMessage as any;
const mockSearchMail = searchMail as unknown as ReturnType<typeof vi.fn>;
const mockFetchMessageBody = fetchMessageBody as unknown as ReturnType<typeof vi.fn>;
const mockFetchMessageHeaders = fetchMessageHeaders as unknown as ReturnType<typeof vi.fn>;
const mockMoveMessage = moveMessage as unknown as ReturnType<typeof vi.fn>;
const mockDeleteMessage = deleteMessage as unknown as ReturnType<typeof vi.fn>;
const mockSyncEmailAccount = syncEmailAccount as unknown as ReturnType<typeof vi.fn>;
const mockRefreshEmailAccount = refreshEmailAccount as unknown as ReturnType<typeof vi.fn>;
const mockSetEmailAccountEnabled = setEmailAccountEnabled as unknown as ReturnType<typeof vi.fn>;
const mockAppendToFolder = appendToFolder as unknown as ReturnType<typeof vi.fn>;
const mockComposeMessage = composeMessage as unknown as ReturnType<typeof vi.fn>;
const mockReplyHeadersFor = replyHeadersFor as unknown as ReturnType<typeof vi.fn>;
const mockCreateMailFolder = createMailFolder as unknown as ReturnType<typeof vi.fn>;
const mockRenameMailFolder = renameMailFolder as unknown as ReturnType<typeof vi.fn>;
const mockDeleteMailFolder = deleteMailFolder as unknown as ReturnType<typeof vi.fn>;
const mockEmptyMailFolder = emptyMailFolder as unknown as ReturnType<typeof vi.fn>;
const mockSaveMessageAttachments = saveMessageAttachments as unknown as ReturnType<typeof vi.fn>;

// Import after mocks
import { getUserAccountIds, formatFrom, createMailTools } from "@/lib/pi/tools/mail-tools";

// Helper to call execute with all required args
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const callExecute = async (execute: any, params: Record<string, unknown>) =>
  execute("call-1", params, undefined, undefined, {} as never);

describe("getUserAccountIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns empty array when user has no accounts", async () => {
    mockEmailAccount.findMany.mockResolvedValue([]);

    const ids = await getUserAccountIds("user-1");
    expect(ids).toEqual([]);
    expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { id: true },
    });
  });

  it("returns account IDs for a single account", async () => {
    mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);

    const ids = await getUserAccountIds("user-1");
    expect(ids).toEqual(["acc-1"]);
  });

  it("returns account IDs for multiple accounts", async () => {
    mockEmailAccount.findMany.mockResolvedValue([
      { id: "acc-1" },
      { id: "acc-2" },
      { id: "acc-3" },
    ]);

    const ids = await getUserAccountIds("user-1");
    expect(ids).toEqual(["acc-1", "acc-2", "acc-3"]);
  });

  it("scopes query to userId", async () => {
    mockEmailAccount.findMany.mockResolvedValue([]);

    await getUserAccountIds("user-abc");
    expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
      where: { userId: "user-abc" },
      select: { id: true },
    });
  });
});

describe("formatFrom", () => {
  it("formats with name and email", () => {
    expect(formatFrom("Alice", "alice@example.com")).toBe("Alice <alice@example.com>");
  });

  it("returns just email when name is null", () => {
    expect(formatFrom(null, "noreply@example.com")).toBe("noreply@example.com");
  });

  it("returns just email when name is empty string", () => {
    expect(formatFrom("", "test@example.com")).toBe("test@example.com");
  });

  it("handles names with special characters", () => {
    expect(formatFrom("O'Brien, John", "john@example.com")).toBe(
      "O'Brien, John <john@example.com>",
    );
  });
});

describe("createMailTools", () => {
  const userId = "user-123";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns all expected tool names", () => {
    const tools = createMailTools(userId);
    const names = tools.map((t) => t.name);
    expect(names).toContain("mail_accounts");
    expect(names).toContain("mail_folders");
    expect(names).toContain("mail_sync");
    expect(names).toContain("mail_list");
    expect(names).toContain("mail_read");
    expect(names).toContain("mail_headers");
    expect(names).toContain("mail_search");
    expect(names).toContain("mail_send");
    expect(names).toContain("mail_tag");
    expect(names).toContain("mail_move");
    expect(names).toContain("mail_delete");
  });

  describe("mail_accounts", () => {
    it("reports why an account's last sync failed", async () => {
      mockEmailAccount.findMany.mockResolvedValue([
        {
          id: "acc-1",
          email: "me@gmx.de",
          enabled: true,
          lastSyncedAt: null,
          lastSyncError: "Authentication failed",
          lastSyncErrorAt: new Date("2025-02-01T10:00:00Z"),
          cachedFolders: null,
        },
      ]);
      mockEmailMessage.groupBy.mockResolvedValue([]);
      mockEmailMessage.count.mockResolvedValue(0);

      const tools = createMailTools(userId);
      const mailAccounts = tools.find((t) => t.name === "mail_accounts")!;

      const result = await callExecute(mailAccounts.execute, {});
      const value = result.structuredContent as {
        accounts: Array<{ lastSyncError: string | null; lastSyncErrorAt: string | null }>;
      };

      expect(value.accounts[0]?.lastSyncError).toBe("Authentication failed");
      expect(value.accounts[0]?.lastSyncErrorAt).toBe("2025-02-01T10:00:00.000Z");
    });
  });

  describe("mail_sync", () => {
    it("syncs incrementally by default", async () => {
      mockEmailAccount.findFirst.mockResolvedValue({ id: "acc-1" });

      const tools = createMailTools(userId);
      const mailSync = tools.find((t) => t.name === "mail_sync")!;

      await callExecute(mailSync.execute, { accountId: "acc-1" });

      expect(mockSyncEmailAccount).toHaveBeenCalledWith("acc-1");
      expect(mockRefreshEmailAccount).not.toHaveBeenCalled();
    });

    it("reads the whole mailbox again when asked for a full refresh", async () => {
      mockEmailAccount.findFirst.mockResolvedValue({ id: "acc-1" });

      const tools = createMailTools(userId);
      const mailSync = tools.find((t) => t.name === "mail_sync")!;

      await callExecute(mailSync.execute, { accountId: "acc-1", full: true });

      expect(mockRefreshEmailAccount).toHaveBeenCalledWith("acc-1");
      expect(mockSyncEmailAccount).not.toHaveBeenCalled();
    });

    it("refuses an account that belongs to someone else", async () => {
      mockEmailAccount.findFirst.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const mailSync = tools.find((t) => t.name === "mail_sync")!;

      await expect(callExecute(mailSync.execute, { accountId: "acc-1" })).rejects.toThrow(
        "not found",
      );
      expect(mockSyncEmailAccount).not.toHaveBeenCalled();
    });
  });

  describe("mail_account_update", () => {
    it("scopes the write to the owner and reports the new state", async () => {
      mockSetEmailAccountEnabled.mockResolvedValue({
        id: "acc-1",
        email: "me@gmx.de",
        enabled: false,
      });

      const tools = createMailTools(userId);
      const update = tools.find((t) => t.name === "mail_account_update")!;

      const result = await callExecute(update.execute, { accountId: "acc-1", enabled: false });
      const value = result.structuredContent as { enabled: boolean };

      expect(mockSetEmailAccountEnabled).toHaveBeenCalledWith({
        userId,
        accountId: "acc-1",
        enabled: false,
      });
      expect(value.enabled).toBe(false);
    });

    it("fails for an account the user does not own", async () => {
      mockSetEmailAccountEnabled.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const update = tools.find((t) => t.name === "mail_account_update")!;

      await expect(
        callExecute(update.execute, { accountId: "acc-9", enabled: true }),
      ).rejects.toThrow("not found");
    });
  });

  describe("mail_folders", () => {
    it("reports the folder sent copies are filed in", async () => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        email: "me@gmx.de",
        cachedFolders: ["Sent", "Gesendet", "Trash"],
        specialFolders: { "\\Sent": "Sent", "\\Trash": "Trash" },
      });
      mockEmailMessage.groupBy.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailFolders = tools.find((t) => t.name === "mail_folders")!;

      const result = await callExecute(mailFolders.execute, { accountId: "acc-1" });
      const value = result.structuredContent as {
        remoteFolders: string[];
        sentFolder: string | null;
      };

      expect(value.sentFolder).toBe("Sent");
      expect(value.remoteFolders).toContain("Gesendet");
    });

    it("reports no sent folder for an account that has never synced", async () => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        email: "me@gmx.de",
        cachedFolders: null,
        specialFolders: null,
      });
      mockEmailMessage.groupBy.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailFolders = tools.find((t) => t.name === "mail_folders")!;

      const result = await callExecute(mailFolders.execute, { accountId: "acc-1" });
      const value = result.structuredContent as { sentFolder: string | null };

      expect(value.sentFolder).toBeNull();
    });
  });

  describe("mail_list", () => {
    it("uses getUserAccountIds for user isolation", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailAccount.findFirst.mockResolvedValue(null);
      mockEmailAccount.findFirst.mockResolvedValue({ id: "acc-1", userId });
      mockEmailAccount.findFirst.mockResolvedValue(null);
      mockEmailMessage.findMany.mockResolvedValue([]);
      mockEmailMessage.count.mockResolvedValue(0);

      const tools = createMailTools(userId);
      const mailList = tools.find((t) => t.name === "mail_list")!;

      await callExecute(mailList.execute, {});

      // Should have called findMany (getUserAccountIds) and then findMany for messages
      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
    });

    it("filters by the folder each account actually calls that", async () => {
      mockEmailAccount.findMany
        .mockResolvedValueOnce([{ id: "acc-1" }, { id: "acc-2" }])
        .mockResolvedValueOnce([
          { id: "acc-1", specialFolders: { "\\Sent": "Gesendet" }, cachedFolders: ["Gesendet"] },
          {
            id: "acc-2",
            specialFolders: { "\\Sent": "Sent Items" },
            cachedFolders: ["Sent Items"],
          },
        ]);
      mockEmailMessage.findMany.mockResolvedValue([]);
      mockEmailMessage.count.mockResolvedValue(0);

      const tools = createMailTools(userId);
      const mailList = tools.find((t) => t.name === "mail_list")!;

      await callExecute(mailList.execute, { folder: "Sent" });

      expect(mockEmailMessage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { accountId: "acc-1", folder: "Gesendet" },
              { accountId: "acc-2", folder: "Sent Items" },
            ],
          }),
        }),
      );
    });

    it("lists the folders that exist when the requested one does not", async () => {
      mockEmailAccount.findMany
        .mockResolvedValueOnce([{ id: "acc-1" }])
        .mockResolvedValueOnce([{ id: "acc-1", specialFolders: {}, cachedFolders: ["Projekte"] }]);

      const tools = createMailTools(userId);
      const mailList = tools.find((t) => t.name === "mail_list")!;

      await expect(callExecute(mailList.execute, { folder: "Sent" })).rejects.toThrow(
        /No folder "Sent".*Projekte/,
      );
    });

    it("formats from field using formatFrom helper", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "1",
          fromName: "Alice",
          fromEmail: "alice@example.com",
          to: "me@example.com",
          subject: "Hello",
          date: new Date("2025-01-01"),
          bodyPreview: "Hi there",
          isRead: false,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          accountId: "acc-1",
        },
        {
          id: "msg-2",
          uid: "2",
          fromName: null,
          fromEmail: "noreply@example.com",
          to: "me@example.com",
          subject: "Notification",
          date: new Date("2025-01-02"),
          bodyPreview: "You have a new notification",
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          accountId: "acc-1",
        },
      ]);
      mockEmailMessage.count.mockResolvedValue(2);

      const tools = createMailTools(userId);
      const mailList = tools.find((t) => t.name === "mail_list")!;

      const result = await callExecute(mailList.execute, {});
      const text = (result.content[0] as { type: string; text: string }).text;

      // First email has name → "Alice <alice@example.com>"
      expect(text).toContain("Alice <alice@example.com>");
      // Second email has no name → just "noreply@example.com"
      expect(text).toContain("noreply@example.com");
    });

    it("throws when accountId belongs to another user", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);

      const tools = createMailTools(userId);
      const mailList = tools.find((t) => t.name === "mail_list")!;

      await expect(callExecute(mailList.execute, { accountId: "other-user-acc" })).rejects.toThrow(
        "Email account other-user-acc not found",
      );
    });
  });

  describe("mail_read", () => {
    it("uses getUserAccountIds for user isolation", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      await callExecute(mailRead.execute, { ids: ["msg-1"] });

      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
    });

    it("formats from field correctly", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "1",
          fromName: "Bob",
          fromEmail: "bob@example.com",
          to: "me@example.com",
          subject: "Test",
          date: new Date("2025-01-01"),
          bodyHtml: "<p>Hello</p>",
          bodyText: "Hello",
          bodyPreview: "Hello",
          isRead: false,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          accountId: "acc-1",
        },
      ]);
      mockEmailMessage.updateMany.mockResolvedValue({ count: 1 });

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const text = (result.content[0] as { type: string; text: string }).text;

      expect(text).toContain("Bob <bob@example.com>");
    });

    it("reads an html-only body as text", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "1",
          fromName: "TIDAL",
          fromEmail: "no-reply@tidal.com",
          to: "me@example.com",
          subject: "Dein Preis ändert sich",
          date: new Date("2025-01-01"),
          bodyHtml: '<div class="email-content"><p>Ab Januar 12,99 Euro.</p></div>',
          bodyText: null,
          bodyPreview: null,
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as {
        emails: Array<{ bodyText: string | null }>;
      };

      expect(value.emails[0]?.bodyText).toContain("Ab Januar 12,99 Euro.");
    });

    it("ignores a whitespace-only text body", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "1",
          fromName: "TIDAL",
          fromEmail: "no-reply@tidal.com",
          to: "me@example.com",
          subject: "Dein Preis ändert sich",
          date: new Date("2025-01-01"),
          bodyHtml: "<p>Ab Januar 12,99 Euro.</p>",
          bodyText: "\n\n",
          bodyPreview: "\n\n",
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as {
        emails: Array<{ bodyText: string | null }>;
      };

      expect(value.emails[0]?.bodyText).toContain("Ab Januar 12,99 Euro.");
    });

    it("fetches the body of a message stored without one", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "1",
          fromName: "TIDAL",
          fromEmail: "no-reply@tidal.com",
          to: "me@example.com",
          subject: "Dein Preis ändert sich",
          date: new Date("2025-01-01"),
          bodyHtml: null,
          bodyText: null,
          bodyPreview: null,
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          accountId: "acc-1",
        },
      ]);
      mockFetchMessageBody.mockResolvedValueOnce({
        bodyHtml: null,
        bodyText: "Ab Januar 12,99 Euro.",
        bodyPreview: "Ab Januar 12,99 Euro.",
      });

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as {
        emails: Array<{ bodyText: string | null }>;
      };

      expect(mockFetchMessageBody).toHaveBeenCalledWith("msg-1");
      expect(value.emails[0]?.bodyText).toBe("Ab Januar 12,99 Euro.");
    });

    it("carries the IMAP UID so a local row is distinguishable from a server copy", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "4211",
          fromName: null,
          fromEmail: "me@gmx.de",
          to: "you@example.com",
          subject: "Rechnung",
          date: new Date("2025-01-01"),
          bodyHtml: null,
          bodyText: "Hi",
          bodyPreview: "Hi",
          isRead: true,
          isStarred: false,
          folder: "Sent",
          tags: [],
          aiSummary: null,
          spamScore: null,
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as { emails: Array<{ uid?: string }> };

      expect(value.emails[0]?.uid).toBe("4211");
    });
  });

  describe("mail_headers", () => {
    const headers = [
      { name: "Received", value: "from mail.example.com by mx.example.com" },
      { name: "Return-Path", value: "<bounce@spam.example>" },
    ];

    it("reads the headers the server delivered with the message", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          fromName: "Spam",
          fromEmail: "deals@spam.example",
          subject: "You won",
        },
      ]);
      mockFetchMessageHeaders.mockResolvedValue(headers);

      const tools = createMailTools(userId);
      const mailHeaders = tools.find((t) => t.name === "mail_headers")!;

      const result = await callExecute(mailHeaders.execute, {
        ids: ["msg-1"],
        names: ["received"],
      });
      const value = result.structuredContent as {
        count: number;
        messages: Array<{ id: string; from: string; headers: typeof headers }>;
      };

      expect(mockFetchMessageHeaders).toHaveBeenCalledWith({
        userId: "user-123",
        messageId: "msg-1",
        names: ["received"],
      });
      expect(value.count).toBe(1);
      expect(value.messages[0]?.from).toBe("Spam <deals@spam.example>");
      expect(value.messages[0]?.headers).toEqual(headers);
    });

    it("refuses a message of another user", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailHeaders = tools.find((t) => t.name === "mail_headers")!;

      await expect(callExecute(mailHeaders.execute, { ids: ["msg-9"] })).rejects.toThrow(
        "Email message msg-9 not found",
      );
      expect(mockFetchMessageHeaders).not.toHaveBeenCalled();
    });

    it("fails when the server no longer holds the message", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        { id: "msg-1", fromName: null, fromEmail: "deals@spam.example", subject: "You won" },
      ]);
      mockFetchMessageHeaders.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const mailHeaders = tools.find((t) => t.name === "mail_headers")!;

      await expect(callExecute(mailHeaders.execute, { ids: ["msg-1"] })).rejects.toThrow(
        "Could not read the headers of message msg-1",
      );
    });
  });

  describe("mail_search", () => {
    it("confines the search to the user's accounts", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockSearchMail.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      await callExecute(mailSearch.execute, { query: "invoice" });

      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
      expect(mockSearchMail).toHaveBeenCalledWith("invoice", {
        accountIds: ["acc-1"],
        filters: {
          accountId: undefined,
          folderPaths: undefined,
          unread: undefined,
          starred: undefined,
          tag: undefined,
          since: undefined,
          until: undefined,
        },
        limit: 21,
        offset: 0,
      });
      expect(mockEmailMessage.findMany).not.toHaveBeenCalled();
    });

    it("resolves a folder reference on each account before searching", async () => {
      mockEmailAccount.findMany
        .mockResolvedValueOnce([{ id: "acc-1" }, { id: "acc-2" }])
        .mockResolvedValueOnce([
          {
            id: "acc-1",
            specialFolders: { "\\Archive": "Archiv" },
            cachedFolders: ["Archiv"],
          },
          {
            id: "acc-2",
            specialFolders: { "\\Archive": "Archive" },
            cachedFolders: ["Archive"],
          },
        ]);
      mockSearchMail.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      await callExecute(mailSearch.execute, {
        query: "invoice",
        folder: "Archive",
        unread: true,
        offset: 20,
      });

      expect(mockSearchMail).toHaveBeenCalledWith(
        "invoice",
        expect.objectContaining({
          filters: expect.objectContaining({
            folderPaths: [
              { accountId: "acc-1", folder: "Archiv" },
              { accountId: "acc-2", folder: "Archive" },
            ],
            unread: true,
          }),
          limit: 21,
          offset: 20,
        }),
      );
    });

    it("reports another page when the search returns more than asked", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockSearchMail.mockResolvedValue(
        Array.from({ length: 3 }, (_, i) => ({
          id: `msg-${i}`,
          fromName: null,
          fromEmail: "a@b.c",
          subject: `Subject ${i}`,
          date: new Date("2025-01-01"),
          bodyPreview: "invoice",
          isRead: true,
          folder: "INBOX",
          accountId: "acc-1",
          score: 1,
        })),
      );

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      const result = await callExecute(mailSearch.execute, { query: "invoice", limit: 2 });
      const value = result.structuredContent as { count: number; hasMore: boolean };

      expect(value.count).toBe(2);
      expect(value.hasMore).toBe(true);
    });

    it("formats from field correctly", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockSearchMail.mockResolvedValue([
        {
          id: "msg-1",
          fromName: null,
          fromEmail: "alerts@service.com",
          subject: "Invoice #123",
          date: new Date("2025-01-01"),
          bodyPreview: "Your invoice is ready",
          isRead: false,
          folder: "INBOX",
          accountId: "acc-1",
          score: 4.2,
        },
      ]);

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      const result = await callExecute(mailSearch.execute, { query: "invoice" });
      const text = (result.content[0] as { type: string; text: string }).text;

      expect(text).toContain("alerts@service.com");
    });

    it("rejects an account that belongs to someone else", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      await expect(
        callExecute(mailSearch.execute, { query: "invoice", accountId: "acc-9" }),
      ).rejects.toThrow("Email account acc-9 not found");
      expect(mockSearchMail).not.toHaveBeenCalled();
    });

    it("returns nothing for an empty query instead of the whole mailbox", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);

      const tools = createMailTools(userId);
      const mailSearch = tools.find((t) => t.name === "mail_search")!;

      const result = await callExecute(mailSearch.execute, { query: "   " });
      const text = JSON.parse((result.content[0] as { text: string }).text);

      expect(text.count).toBe(0);
      expect(mockSearchMail).not.toHaveBeenCalled();
    });
  });

  describe("mail_folder tools", () => {
    beforeEach(() => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        email: "me@example.com",
        cachedFolders: ["Receipts", "Trash", "Sent"],
        specialFolders: { "\\Trash": "Trash", "\\Sent": "Sent" },
      });
    });

    it("creates a folder on the account the user owns", async () => {
      mockCreateMailFolder.mockResolvedValue({ path: "Archive/2026", created: true });

      const tools = createMailTools(userId);
      const create = tools.find((t) => t.name === "mail_folder_create")!;

      await callExecute(create.execute, { accountId: "acc-1", path: "Archive/2026" });

      expect(mockEmailAccount.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "acc-1", userId } }),
      );
      expect(mockCreateMailFolder).toHaveBeenCalledWith({
        accountId: "acc-1",
        userId,
        path: "Archive/2026",
      });
    });

    it("refuses to rename INBOX", async () => {
      const tools = createMailTools(userId);
      const rename = tools.find((t) => t.name === "mail_folder_rename")!;

      await expect(
        callExecute(rename.execute, { accountId: "acc-1", from: "INBOX", to: "Post" }),
      ).rejects.toThrow("INBOX cannot be renamed");
      expect(mockRenameMailFolder).not.toHaveBeenCalled();
    });

    it("refuses to delete a special folder", async () => {
      const tools = createMailTools(userId);
      const remove = tools.find((t) => t.name === "mail_folder_delete")!;

      await expect(
        callExecute(remove.execute, { accountId: "acc-1", path: "Sent" }),
      ).rejects.toThrow("special folders");
      expect(mockDeleteMailFolder).not.toHaveBeenCalled();
    });

    it("deletes a folder the account holds as ordinary mail", async () => {
      mockDeleteMailFolder.mockResolvedValue({ path: "Receipts", messages: 3 });

      const tools = createMailTools(userId);
      const remove = tools.find((t) => t.name === "mail_folder_delete")!;

      const result = await callExecute(remove.execute, { accountId: "acc-1", path: "Receipts" });
      const value = result.structuredContent as { path: string; messages: number };

      expect(mockDeleteMailFolder).toHaveBeenCalledWith({
        accountId: "acc-1",
        userId,
        path: "Receipts",
      });
      expect(value).toEqual({ path: "Receipts", messages: 3 });
    });

    it("empties the trash folder the account resolved", async () => {
      mockEmptyMailFolder.mockResolvedValue({ folder: "Trash", messages: 8 });

      const tools = createMailTools(userId);
      const empty = tools.find((t) => t.name === "mail_empty_trash")!;

      const result = await callExecute(empty.execute, { accountId: "acc-1" });
      const value = result.structuredContent as { folder: string; messages: number };

      expect(mockEmptyMailFolder).toHaveBeenCalledWith({
        accountId: "acc-1",
        userId,
        folder: "Trash",
      });
      expect(value.messages).toBe(8);
    });

    it("reports an account that has no trash folder", async () => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        email: "me@example.com",
        cachedFolders: [],
        specialFolders: {},
      });

      const tools = createMailTools(userId);
      const empty = tools.find((t) => t.name === "mail_empty_trash")!;

      await expect(callExecute(empty.execute, { accountId: "acc-1" })).rejects.toThrow(
        "no trash folder",
      );
      expect(mockEmptyMailFolder).not.toHaveBeenCalled();
    });

    it("refuses a folder operation on an account the user does not own", async () => {
      mockEmailAccount.findFirst.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const create = tools.find((t) => t.name === "mail_folder_create")!;

      await expect(
        callExecute(create.execute, { accountId: "acc-9", path: "Archive" }),
      ).rejects.toThrow("Email account acc-9 not found");
      expect(mockCreateMailFolder).not.toHaveBeenCalled();
    });
  });

  describe("mail_read attachments", () => {
    it("reports the files a message carries with the path their bytes sit at", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "42",
          fromName: null,
          fromEmail: "billing@example.com",
          to: "me@example.com",
          cc: null,
          subject: "Invoice",
          date: new Date("2026-01-02T10:00:00Z"),
          bodyHtml: null,
          bodyText: "Your invoice is attached",
          bodyPreview: "Your invoice is attached",
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          attachments: [
            {
              filename: "invoice.pdf",
              contentType: "application/pdf",
              size: 2048,
              path: "mail-attachments/msg-1/invoice.pdf",
            },
          ],
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as {
        emails: Array<{ attachments?: Array<{ filename: string; path: string }> }>;
      };

      expect(value.emails[0]?.attachments).toEqual([
        {
          filename: "invoice.pdf",
          contentType: "application/pdf",
          size: 2048,
          path: "mail-attachments/msg-1/invoice.pdf",
        },
      ]);
    });

    it("reports a file whose bytes are still on the mail server", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "42",
          fromName: null,
          fromEmail: "billing@example.com",
          to: "me@example.com",
          cc: null,
          subject: "Invoice",
          date: new Date("2026-01-02T10:00:00Z"),
          bodyHtml: null,
          bodyText: "hi",
          bodyPreview: "hi",
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          attachments: [{ filename: "invoice.pdf", contentType: "application/pdf", size: 2048 }],
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as {
        emails: Array<{ attachments?: Array<{ filename: string; path?: string | null }> }>;
      };

      expect(value.emails[0]?.attachments).toEqual([
        { filename: "invoice.pdf", contentType: "application/pdf", size: 2048 },
      ]);
    });

    it("answers with an empty list for a message with no attachments", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([
        {
          id: "msg-1",
          uid: "42",
          fromName: null,
          fromEmail: "billing@example.com",
          to: "me@example.com",
          cc: null,
          subject: "Invoice",
          date: new Date("2026-01-02T10:00:00Z"),
          bodyHtml: null,
          bodyText: "hi",
          bodyPreview: "hi",
          isRead: true,
          isStarred: false,
          folder: "INBOX",
          tags: [],
          aiSummary: null,
          spamScore: null,
          attachments: null,
          accountId: "acc-1",
        },
      ]);

      const tools = createMailTools(userId);
      const mailRead = tools.find((t) => t.name === "mail_read")!;

      const result = await callExecute(mailRead.execute, { ids: ["msg-1"] });
      const value = result.structuredContent as { emails: Array<{ attachments?: unknown[] }> };

      expect(value.emails[0]?.attachments).toEqual([]);
    });
  });

  describe("mail_attachment_save", () => {
    it("saves the files of a message for its owner", async () => {
      mockSaveMessageAttachments.mockResolvedValue({
        attachments: [
          {
            filename: "invoice.pdf",
            contentType: "application/pdf",
            size: 9,
            path: "mail-attachments/msg-1/invoice.pdf",
          },
        ],
        written: ["invoice.pdf"],
      });

      const tools = createMailTools(userId);
      const save = tools.find((t) => t.name === "mail_attachment_save")!;

      const result = await callExecute(save.execute, { id: "msg-1" });
      const value = result.structuredContent as {
        count: number;
        attachments: Array<{ path?: string }>;
      };

      expect(mockSaveMessageAttachments).toHaveBeenCalledWith({
        userId,
        messageId: "msg-1",
      });
      expect(value.count).toBe(1);
      expect(value.attachments[0]?.path).toBe("mail-attachments/msg-1/invoice.pdf");
    });

    it("asks for one file when a name is given", async () => {
      mockSaveMessageAttachments.mockResolvedValue({ attachments: [], written: [] });

      const tools = createMailTools(userId);
      const save = tools.find((t) => t.name === "mail_attachment_save")!;

      await callExecute(save.execute, { id: "msg-1", filenames: ["invoice.pdf"] });

      expect(mockSaveMessageAttachments).toHaveBeenCalledWith({
        userId,
        messageId: "msg-1",
        filenames: ["invoice.pdf"],
      });
    });

    it("refuses a message that is not there", async () => {
      mockSaveMessageAttachments.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const save = tools.find((t) => t.name === "mail_attachment_save")!;

      await expect(callExecute(save.execute, { id: "msg-9" })).rejects.toThrow("not found");
    });
  });

  describe("mail_tag", () => {
    it("uses getUserAccountIds for user isolation", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([]);

      const tools = createMailTools(userId);
      const mailTag = tools.find((t) => t.name === "mail_tag")!;

      await callExecute(mailTag.execute, { ids: ["msg-1"], addTags: ["important"] });

      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
    });
  });

  describe("mail_move", () => {
    it("uses getUserAccountIds for user isolation", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([]);
      mockEmailMessage.updateMany.mockResolvedValue({ count: 0 });

      const tools = createMailTools(userId);
      const mailMove = tools.find((t) => t.name === "mail_move")!;

      await callExecute(mailMove.execute, { ids: ["msg-1"], folder: "Archive" });

      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
    });

    it("moves into the folder the account actually calls that", async () => {
      mockEmailAccount.findMany.mockResolvedValueOnce([{ id: "acc-1" }]).mockResolvedValueOnce([
        {
          id: "acc-1",
          email: "me@gmx.de",
          specialFolders: { "\\Sent": "Gesendet" },
          cachedFolders: ["Gesendet", "Gelöscht"],
        },
      ]);
      mockEmailMessage.findMany.mockResolvedValue([
        { id: "msg-1", uid: "42", folder: "INBOX", accountId: "acc-1" },
      ]);

      const tools = createMailTools(userId);
      const mailMove = tools.find((t) => t.name === "mail_move")!;

      const result = await callExecute(mailMove.execute, { ids: ["msg-1"], folder: "Sent" });
      const value = result.structuredContent as { moved: number; folder: string };

      expect(mockMoveMessage).toHaveBeenCalledWith("acc-1", "INBOX", "42", "Gesendet");
      expect(value).toEqual({ moved: 1, folder: "Gesendet" });
    });

    it("names the folders it does have when the target is unknown", async () => {
      mockEmailAccount.findMany
        .mockResolvedValueOnce([{ id: "acc-1" }])
        .mockResolvedValueOnce([
          { id: "acc-1", email: "me@gmx.de", specialFolders: {}, cachedFolders: ["Projekte"] },
        ]);
      mockEmailMessage.findMany.mockResolvedValue([
        { id: "msg-1", uid: "42", folder: "INBOX", accountId: "acc-1" },
      ]);

      const tools = createMailTools(userId);
      const mailMove = tools.find((t) => t.name === "mail_move")!;

      await expect(
        callExecute(mailMove.execute, { ids: ["msg-1"], folder: "Nirgendwo" }),
      ).rejects.toThrow(/has no folder "Nirgendwo".*Projekte/);
    });
  });

  describe("mail_delete", () => {
    it("uses getUserAccountIds for user isolation", async () => {
      mockEmailAccount.findMany.mockResolvedValue([{ id: "acc-1" }]);
      mockEmailMessage.findMany.mockResolvedValue([]);
      mockEmailMessage.deleteMany.mockResolvedValue({ count: 0 });

      const tools = createMailTools(userId);
      const mailDelete = tools.find((t) => t.name === "mail_delete")!;

      await callExecute(mailDelete.execute, { ids: ["msg-1"] });

      expect(mockEmailAccount.findMany).toHaveBeenCalledWith({
        where: { userId: "user-123" },
        select: { id: true },
      });
    });

    it("moves the message to the account's trash folder instead of expunging it", async () => {
      mockEmailAccount.findMany.mockResolvedValueOnce([{ id: "acc-1" }]).mockResolvedValueOnce([
        {
          id: "acc-1",
          specialFolders: { "\\Trash": "Gelöscht" },
          cachedFolders: ["Gelöscht"],
        },
      ]);
      mockEmailMessage.findMany.mockResolvedValue([
        { id: "msg-1", uid: "42", folder: "INBOX", accountId: "acc-1" },
      ]);

      const tools = createMailTools(userId);
      const mailDelete = tools.find((t) => t.name === "mail_delete")!;

      await callExecute(mailDelete.execute, { ids: ["msg-1"] });

      expect(mockMoveMessage).toHaveBeenCalledWith("acc-1", "INBOX", "42", "Gelöscht");
      expect(mockDeleteMessage).not.toHaveBeenCalled();
    });
  });

  describe("mail_send", () => {
    const sendParams = {
      accountId: "acc-1",
      to: ["you@example.com"],
      subject: "hi",
      body: "body",
    };

    beforeEach(() => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        userId,
        email: "me@example.com",
        encryptedPassword: "enc",
      });
      vi.mocked(sendMailForAccount).mockResolvedValue({
        messageId: "msg-123",
        sentFolder: "Sent",
      });
    });

    it("scopes the sending account to the caller's user", async () => {
      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      await callExecute(mailSend.execute, sendParams);

      expect(mockEmailAccount.findFirst).toHaveBeenCalledWith({
        where: { id: "acc-1", userId: "user-123" },
      });
    });

    it("reports the folder the sent copy was filed in", async () => {
      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      const result = await callExecute(mailSend.execute, sendParams);

      expect(result.structuredContent).toEqual({
        sent: true,
        messageId: "msg-123",
        to: ["you@example.com"],
        subject: "hi",
        sentFolder: "Sent",
      });
    });

    it("still reports the send when no copy could be filed in Sent", async () => {
      vi.mocked(sendMailForAccount).mockResolvedValue({
        messageId: "msg-123",
        sentFolder: null,
      });

      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      const result = await callExecute(mailSend.execute, sendParams);

      expect(result.structuredContent).toMatchObject({ sent: true, sentFolder: null });
    });

    it("refuses to send from an account the user does not own", async () => {
      mockEmailAccount.findFirst.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      await expect(callExecute(mailSend.execute, sendParams)).rejects.toThrow(
        "Email account acc-1 not found",
      );
      expect(sendMailForAccount).not.toHaveBeenCalled();
    });

    it("passes Cc, Bcc and the thread ids of the answered message through", async () => {
      mockReplyHeadersFor.mockResolvedValue({
        inReplyTo: "<orig@example.com>",
        references: "<root@example.com> <orig@example.com>",
      });

      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      await callExecute(mailSend.execute, {
        ...sendParams,
        cc: ["cc@example.com"],
        bcc: ["bcc@example.com"],
        replyToMessageId: "msg-1",
      });

      expect(mockReplyHeadersFor).toHaveBeenCalledWith({ userId, messageId: "msg-1" });
      expect(sendMailForAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          cc: ["cc@example.com"],
          bcc: ["bcc@example.com"],
          inReplyTo: "<orig@example.com>",
          references: "<root@example.com> <orig@example.com>",
        }),
      );
    });

    it("refuses to answer a message it cannot read the thread ids of", async () => {
      mockReplyHeadersFor.mockResolvedValue(null);

      const tools = createMailTools(userId);
      const mailSend = tools.find((t) => t.name === "mail_send")!;

      await expect(
        callExecute(mailSend.execute, { ...sendParams, replyToMessageId: "msg-9" }),
      ).rejects.toThrow(/no Message-ID/);
      expect(sendMailForAccount).not.toHaveBeenCalled();
    });
  });

  describe("mail_draft", () => {
    beforeEach(() => {
      mockEmailAccount.findFirst.mockResolvedValue({
        id: "acc-1",
        userId,
        email: "me@example.com",
      });
      mockAppendToFolder.mockResolvedValue({ folder: "Drafts", uid: "31" });
      mockEmailMessage.create.mockResolvedValue({ id: "draft-row-1" });
    });

    it("leaves the message in Drafts and keeps Bcc for the sender to see", async () => {
      const tools = createMailTools(userId);
      const mailDraft = tools.find((t) => t.name === "mail_draft")!;

      const result = await callExecute(mailDraft.execute, {
        accountId: "acc-1",
        to: ["you@example.com"],
        bcc: ["audit@example.com"],
        subject: "hi",
        body: "body",
      });
      const value = result.structuredContent as { saved: boolean; id: string; folder: string };

      expect(mockComposeMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "me@example.com",
          bcc: ["audit@example.com"],
          to: ["you@example.com"],
        }),
        { keepBcc: true },
      );
      expect(mockAppendToFolder).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: "acc-1", specialUse: "\\Drafts", flags: ["\\Draft"] }),
      );
      expect(value).toMatchObject({ saved: true, id: "draft-row-1", folder: "Drafts" });
    });

    it("writes the draft into the mailbox list so it can be found again", async () => {
      const tools = createMailTools(userId);
      const mailDraft = tools.find((t) => t.name === "mail_draft")!;

      await callExecute(mailDraft.execute, {
        accountId: "acc-1",
        to: ["you@example.com"],
        subject: "hi",
        body: "body",
      });

      expect(mockEmailMessage.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            accountId: "acc-1",
            uid: "31",
            folder: "Drafts",
            subject: "hi",
            to: "you@example.com",
            isRead: true,
          }),
        }),
      );
    });

    it("still reports the draft when its row cannot be written", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      mockEmailMessage.create.mockRejectedValue(new Error("Unique constraint failed"));

      const tools = createMailTools(userId);
      const mailDraft = tools.find((t) => t.name === "mail_draft")!;

      const result = await callExecute(mailDraft.execute, {
        accountId: "acc-1",
        to: ["you@example.com"],
        subject: "hi",
        body: "body",
      });
      const value = result.structuredContent as { saved: boolean; id: string | null };

      expect(value.saved).toBe(true);
      expect(value.id).toBeNull();
      expect(console.error).toHaveBeenCalled();
      vi.mocked(console.error).mockRestore();
    });

    it("reports the draft without a row when the server sends no UID back", async () => {
      mockAppendToFolder.mockResolvedValue({ folder: "Drafts", uid: null });

      const tools = createMailTools(userId);
      const mailDraft = tools.find((t) => t.name === "mail_draft")!;

      const result = await callExecute(mailDraft.execute, {
        accountId: "acc-1",
        to: ["you@example.com"],
        subject: "hi",
        body: "body",
      });
      const value = result.structuredContent as { saved: boolean; id: string | null };

      expect(value.saved).toBe(true);
      expect(value.id).toBeNull();
      expect(mockEmailMessage.create).not.toHaveBeenCalled();
    });
  });
});
