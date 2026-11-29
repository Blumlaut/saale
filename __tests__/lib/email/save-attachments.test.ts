import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import fs from "fs/promises";
import path from "path";

const fetchOne = vi.fn();
const mailboxOpen = vi.fn();
const mailboxClose = vi.fn();
const connect = vi.fn();
const logout = vi.fn();

const workspace = path.join(os.tmpdir(), `saale-save-attachments-${process.pid}`);

vi.mock("imapflow", () => {
  class MockImapFlow {
    connect = connect;
    logout = logout;
    fetchOne = fetchOne;
    mailboxOpen = mailboxOpen;
    mailboxClose = mailboxClose;
  }

  return { ImapFlow: MockImapFlow };
});

vi.mock("@/lib/sandbox/workspace", () => ({
  userWorkspacePath: () => workspace,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailAccount: { findUnique: vi.fn() },
    emailMessage: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn(() => "test-password"),
}));

import { prisma } from "@/lib/db";
import { fetchMessageBody, saveMessageAttachments } from "@/lib/email/imap";
import { mailAttachmentDir } from "@/lib/email/attachments";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockAccountFindUnique = vi.mocked(prisma.emailAccount.findUnique as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageFindFirst = vi.mocked(prisma.emailMessage.findFirst as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageUpdate = vi.mocked(prisma.emailMessage.update as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockMessageFindUnique = vi.mocked(prisma.emailMessage.findUnique as any);

const RAW = [
  "From: sender@example.com",
  "To: me@example.com",
  "Subject: Invoice",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="BOUND"',
  "",
  "--BOUND",
  "Content-Type: text/plain",
  "",
  "body",
  "--BOUND",
  'Content-Type: application/pdf; name="invoice.pdf"',
  "Content-Transfer-Encoding: base64",
  'Content-Disposition: attachment; filename="invoice.pdf"',
  "",
  Buffer.from("pdf-bytes").toString("base64"),
  "--BOUND--",
  "",
].join("\r\n");

const row = {
  id: "msg-1",
  accountId: "acc-1",
  uid: "42",
  folder: "INBOX",
  attachments: [{ filename: "invoice.pdf", contentType: "application/pdf", size: 9 }],
  account: { userId: "user-1" },
};

beforeEach(async () => {
  vi.clearAllMocks();
  mockAccountFindUnique.mockResolvedValue({
    id: "acc-1",
    email: "me@example.com",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecure: true,
    encryptedPassword: "encrypted",
    specialFolders: null,
  });
  connect.mockResolvedValue(undefined);
  logout.mockResolvedValue(undefined);
  mailboxOpen.mockResolvedValue(undefined);
  mailboxClose.mockResolvedValue(undefined);
  fetchOne.mockResolvedValue({ source: Buffer.from(RAW) });
  mockMessageUpdate.mockResolvedValue({});
  await fs.rm(workspace, { recursive: true, force: true });
});

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

describe("saveMessageAttachments", () => {
  it("reads the message again and writes the file that was asked for", async () => {
    mockMessageFindFirst.mockResolvedValue(row);

    const saved = await saveMessageAttachments({ userId: "user-1", messageId: "msg-1" });

    expect(mockMessageFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "msg-1", account: { userId: "user-1" } },
      }),
    );
    expect(saved?.written).toEqual(["invoice.pdf"]);
    expect(saved?.attachments[0]?.path).toBe(`${mailAttachmentDir("msg-1")}/invoice.pdf`);
    await expect(
      fs.readFile(path.join(workspace, mailAttachmentDir("msg-1"), "invoice.pdf"), "utf8"),
    ).resolves.toBe("pdf-bytes");
    expect(mockMessageUpdate).toHaveBeenCalledWith({
      where: { id: "msg-1" },
      data: {
        attachments: [
          expect.objectContaining({
            filename: "invoice.pdf",
            path: `${mailAttachmentDir("msg-1")}/invoice.pdf`,
          }),
        ],
      },
    });
  });

  it("answers a file already on disk without opening the mail server", async () => {
    mockMessageFindFirst.mockResolvedValue({
      ...row,
      attachments: [{ ...row.attachments[0], path: `${mailAttachmentDir("msg-1")}/invoice.pdf` }],
    });

    const saved = await saveMessageAttachments({ userId: "user-1", messageId: "msg-1" });

    expect(saved?.written).toEqual([]);
    expect(saved?.attachments[0]?.path).toBe(`${mailAttachmentDir("msg-1")}/invoice.pdf`);
    expect(fetchOne).not.toHaveBeenCalled();
    expect(mockMessageUpdate).not.toHaveBeenCalled();
  });

  it("reads a message nobody opened yet before giving up on its attachments", async () => {
    mockMessageFindUnique.mockResolvedValue({
      ...row,
      attachments: null,
      bodyText: null,
      bodyHtml: null,
      bodyPreview: null,
    });
    mockMessageFindFirst.mockResolvedValue({ ...row, attachments: null });
    mockMessageUpdate.mockImplementation((args: { data: Record<string, unknown> }) => ({
      ...row,
      ...args.data,
    }));

    const saved = await saveMessageAttachments({ userId: "user-1", messageId: "msg-1" });

    expect(fetchOne).toHaveBeenCalled();
    expect(saved?.attachments.map((file) => file.filename)).toContain("invoice.pdf");
  });

  it("names the files a message does have when one asked for is missing", async () => {
    mockMessageFindFirst.mockResolvedValue(row);

    await expect(
      saveMessageAttachments({ userId: "user-1", messageId: "msg-1", filenames: ["nope.pdf"] }),
    ).rejects.toThrow("invoice.pdf");
    expect(fetchOne).not.toHaveBeenCalled();
  });

  it("returns nothing for a message that was already deleted", async () => {
    mockMessageFindFirst.mockResolvedValue(null);

    expect(await saveMessageAttachments({ userId: "user-1", messageId: "msg-9" })).toBeNull();
    expect(fetchOne).not.toHaveBeenCalled();
  });

  it("answers an opened message without attachments without a fetch", async () => {
    mockMessageFindFirst.mockResolvedValue({
      ...row,
      attachments: null,
      bodyText: "Invoice attached",
    });

    const saved = await saveMessageAttachments({ userId: "user-1", messageId: "msg-1" });

    expect(saved).toEqual({ attachments: [], written: [] });
    expect(fetchOne).not.toHaveBeenCalled();
  });

  it("drops the connection even when the server hands back no source", async () => {
    mockMessageFindFirst.mockResolvedValue(row);
    fetchOne.mockResolvedValue(undefined);

    await expect(saveMessageAttachments({ userId: "user-1", messageId: "msg-1" })).rejects.toThrow(
      "No source returned",
    );
    expect(logout).toHaveBeenCalled();
  });
});

describe("fetchMessageBody", () => {
  it("keeps the path of a file saved before the body is read again", async () => {
    mockMessageFindUnique.mockResolvedValue({
      ...row,
      attachments: [
        {
          filename: "invoice.pdf",
          contentType: "application/pdf",
          size: 9,
          path: `${mailAttachmentDir("msg-1")}/invoice.pdf`,
        },
      ],
    });
    mockMessageUpdate.mockImplementation((args: { data: Record<string, unknown> }) => ({
      ...row,
      ...args.data,
    }));

    const body = await fetchMessageBody("msg-1");

    expect(body?.attachments).toEqual([
      {
        filename: "invoice.pdf",
        contentType: "application/pdf",
        size: 9,
        path: `${mailAttachmentDir("msg-1")}/invoice.pdf`,
      },
    ]);
    expect(mockMessageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          attachments: [expect.objectContaining({ filename: "invoice.pdf" })],
        }),
      }),
    );
    // Reading the body writes nothing: the bytes were already on disk.
    await expect(
      fs.stat(path.join(workspace, mailAttachmentDir("msg-1"), "invoice.pdf")),
    ).rejects.toThrow();
  });
});
