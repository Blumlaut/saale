import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import os from "os";
import fs from "fs/promises";
import path from "path";

const workspace = path.join(os.tmpdir(), `saale-mail-attachments-${process.pid}`);

vi.mock("@/lib/sandbox/workspace", () => ({
  userWorkspacePath: () => workspace,
}));

import { saveMailAttachments, mailAttachmentDir } from "@/lib/email/attachments";

beforeEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

afterEach(async () => {
  await fs.rm(workspace, { recursive: true, force: true });
});

describe("saveMailAttachments", () => {
  it("writes each file into the user's workspace and describes where it went", async () => {
    const saved = await saveMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [
        { filename: "invoice.pdf", contentType: "application/pdf", content: Buffer.from("pdf") },
        { filename: "photo.jpg", contentType: "image/jpeg", content: Buffer.from("jpg") },
      ],
    });

    expect(saved).toEqual([
      {
        filename: "invoice.pdf",
        contentType: "application/pdf",
        size: 3,
        path: `${mailAttachmentDir("msg-1")}/invoice.pdf`,
      },
      {
        filename: "photo.jpg",
        contentType: "image/jpeg",
        size: 3,
        path: `${mailAttachmentDir("msg-1")}/photo.jpg`,
      },
    ]);
    await expect(
      fs.readFile(path.join(workspace, mailAttachmentDir("msg-1"), "invoice.pdf"), "utf8"),
    ).resolves.toBe("pdf");
  });

  it("keeps two files with the same name apart", async () => {
    const saved = await saveMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [
        { filename: "report.pdf", contentType: "application/pdf", content: Buffer.from("one") },
        { filename: "report.pdf", contentType: "application/pdf", content: Buffer.from("two") },
      ],
    });

    expect(saved.map((file) => file.path)).toEqual([
      `${mailAttachmentDir("msg-1")}/report.pdf`,
      `${mailAttachmentDir("msg-1")}/report-2.pdf`,
    ]);
    expect(saved).toHaveLength(2);
  });

  it("names a file the sender left unnamed", async () => {
    const saved = await saveMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [{ contentType: "image/png", content: Buffer.from("png") }],
    });

    expect(saved[0]?.filename).toBe("attachment-1");
    expect(saved[0]?.contentType).toBe("image/png");
  });

  it("ignores empty parts and writes nothing at all", async () => {
    const saved = await saveMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [{ filename: "empty.txt", contentType: "text/plain", content: Buffer.alloc(0) }],
    });

    expect(saved).toEqual([]);
    await expect(fs.stat(path.join(workspace, mailAttachmentDir("msg-1")))).rejects.toThrow();
  });

  it("keeps a name inside the directory it was given", async () => {
    const saved = await saveMailAttachments({
      userId: "user-1",
      messageId: "msg-1",
      attachments: [
        { filename: "../../etc/passwd", contentType: "text/plain", content: Buffer.from("x") },
      ],
    });

    expect(saved[0]?.path).toBe(`${mailAttachmentDir("msg-1")}/passwd`);
  });
});
