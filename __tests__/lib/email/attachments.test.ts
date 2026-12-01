import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import fs from "fs/promises";
import path from "path";

const workspace = path.join(os.tmpdir(), `saale-mail-attachments-${process.pid}`);

vi.mock("@/lib/sandbox/workspace", () => ({
  userWorkspacePath: () => workspace,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    emailMessage: { findMany: vi.fn(), deleteMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  collectMailAttachments,
  deleteMessagesWithAttachments,
  mailAttachmentDir,
  mailAttachmentsFrom,
} from "@/lib/email/attachments";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFindMany = vi.mocked(prisma.emailMessage.findMany as any);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockDeleteMany = vi.mocked(prisma.emailMessage.deleteMany as any);

const invoice = {
  filename: "invoice.pdf",
  contentType: "application/pdf",
  content: Buffer.from("pdf"),
};
const photo = { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.from("jpg") };

beforeEach(async () => {
  vi.clearAllMocks();
  await fs.rm(workspace, { recursive: true, force: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(workspace, { recursive: true, force: true });
});

describe("collectMailAttachments", () => {
  it("describes the files without writing any of them", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [invoice, photo],
    });

    expect(collected).toEqual([
      { filename: "invoice.pdf", contentType: "application/pdf", size: 3 },
      { filename: "photo.jpg", contentType: "image/jpeg", size: 3 },
    ]);
    await expect(fs.stat(path.join(workspace, mailAttachmentDir("msg-1")))).rejects.toThrow();
  });

  it("writes only the file that was asked for", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [invoice, photo],
      write: { filenames: new Set(["invoice.pdf"]) },
    });

    expect(collected[0]?.path).toBe(`${mailAttachmentDir("msg-1")}/invoice.pdf`);
    expect(collected[1]?.path).toBeUndefined();
    await expect(
      fs.readFile(path.join(workspace, mailAttachmentDir("msg-1"), "invoice.pdf"), "utf8"),
    ).resolves.toBe("pdf");
    await expect(
      fs.stat(path.join(workspace, mailAttachmentDir("msg-1"), "photo.jpg")),
    ).rejects.toThrow();
  });

  it("writes an inline image with the body, since the body is what shows it", async () => {
    const hero = {
      filename: "hero.png",
      contentType: "image/png",
      content: Buffer.from("png"),
      contentId: "hero@example.com",
    };

    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [hero, photo],
    });

    expect(collected[0]).toEqual({
      filename: "hero.png",
      contentType: "image/png",
      size: 3,
      contentId: "hero@example.com",
      path: `${mailAttachmentDir("msg-1")}/hero.png`,
    });
    // A file the body does not name waits for someone to ask for it.
    expect(collected[1]?.path).toBeUndefined();
    await expect(
      fs.readFile(path.join(workspace, mailAttachmentDir("msg-1"), "hero.png"), "utf8"),
    ).resolves.toBe("png");
  });

  it("writes every file when the whole message is asked for", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [invoice, photo],
      write: "all",
    });

    expect(collected.map((file) => file.path)).toEqual([
      `${mailAttachmentDir("msg-1")}/invoice.pdf`,
      `${mailAttachmentDir("msg-1")}/photo.jpg`,
    ]);
  });

  it("keeps two files with the same name apart", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [invoice, { ...invoice, content: Buffer.from("second") }],
      write: "all",
    });

    expect(collected.map((file) => file.filename)).toEqual(["invoice.pdf", "invoice-2.pdf"]);
    expect(collected.map((file) => file.path)).toEqual([
      `${mailAttachmentDir("msg-1")}/invoice.pdf`,
      `${mailAttachmentDir("msg-1")}/invoice-2.pdf`,
    ]);
  });

  it("names a file the sender left unnamed", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [{ contentType: "image/png", content: Buffer.from("png") }],
    });

    expect(collected[0]?.filename).toBe("attachment-1");
    expect(collected[0]?.contentType).toBe("image/png");
  });

  it("ignores empty parts", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [{ filename: "empty.txt", contentType: "text/plain", content: Buffer.alloc(0) }],
    });

    expect(collected).toEqual([]);
  });

  it("keeps a name inside the directory it was given", async () => {
    const collected = await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [{ ...invoice, filename: "../../etc/passwd" }],
      write: "all",
    });

    expect(collected[0]?.path).toBe(`${mailAttachmentDir("msg-1")}/passwd`);
  });
});

describe("mailAttachmentsFrom", () => {
  it("accepts what the column holds and ignores anything else", () => {
    expect(
      mailAttachmentsFrom([
        { filename: "a.pdf", contentType: "application/pdf", size: 1 },
        { nope: true },
        null,
      ]),
    ).toEqual([{ filename: "a.pdf", contentType: "application/pdf", size: 1 }]);
    expect(mailAttachmentsFrom(null)).toEqual([]);
  });
});

describe("deleteMessagesWithAttachments", () => {
  it("deletes the rows and the files they pointed at", async () => {
    await collectMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [invoice],
      write: "all",
    });
    mockFindMany.mockResolvedValue([
      { id: "msg-1", account: { userId: "user-1" } },
      { id: "msg-2", account: { userId: "user-1" } },
    ]);
    mockDeleteMany.mockResolvedValue({ count: 2 });

    const deleted = await deleteMessagesWithAttachments({ where: { accountId: "acc-1" } });

    expect(deleted).toBe(2);
    await expect(fs.stat(path.join(workspace, mailAttachmentDir("msg-1")))).rejects.toThrow();
  });

  it("does not touch the database when there is nothing to delete", async () => {
    mockFindMany.mockResolvedValue([]);

    await deleteMessagesWithAttachments({ where: { accountId: "acc-1" } });

    expect(mockDeleteMany).not.toHaveBeenCalled();
  });
});
