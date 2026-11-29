import fs from "fs/promises";
import path from "path";
import type { SendMailOptions } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { mimeTypeForName } from "@/lib/files/mime";
import { sanitizeHeader } from "./header";

/** Max total attachment size (20 MB to leave headroom for provider limits) */
const MAX_TOTAL_ATTACHMENT_SIZE = 20 * 1024 * 1024;

/** What a message is made of, before it has a sender or a rendered form. */
export interface ComposeParams {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  bodyHtml?: string;
  replyTo?: string;
  /** Message-ID of the message being answered. */
  inReplyTo?: string;
  /** The thread's Message-IDs, oldest first. */
  references?: string;
  /** File paths relative to a base directory (e.g. user workspace). */
  attachmentPaths?: string[];
  /** Base directory to resolve attachment paths against. */
  attachmentBaseDir?: string;
}

/** A rendered message, and the options it was rendered from. */
export interface ComposedMessage {
  messageId: string;
  raw: Buffer;
  date: Date;
  mailOptions: SendMailOptions;
}

/**
 * Resolve attachment paths and read file contents.
 * Returns an array of nodemailer-compatible attachment objects.
 */
async function resolveAttachments(
  baseDir: string,
  filePaths: string[],
): Promise<Array<{ filename: string; content: Buffer; contentType: string }>> {
  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  let totalSize = 0;

  for (const filePath of filePaths) {
    const resolved = path.resolve(baseDir, filePath);
    const normalizedBase = path.resolve(baseDir);

    // Escape detection
    if (!resolved.startsWith(normalizedBase + path.sep) && resolved !== normalizedBase) {
      throw new Error(`Access denied: path "${filePath}" escapes workspace`);
    }

    let stats;
    try {
      stats = await fs.stat(resolved);
    } catch {
      throw new Error(`Attachment not found: ${filePath}`);
    }

    if (!stats.isFile()) {
      throw new Error(`Not a file: ${filePath}`);
    }

    totalSize += stats.size;
    if (totalSize > MAX_TOTAL_ATTACHMENT_SIZE) {
      throw new Error(
        `Total attachment size (${(totalSize / 1024 / 1024).toFixed(1)}MB) exceeds limit (${(MAX_TOTAL_ATTACHMENT_SIZE / 1024 / 1024).toFixed(0)}MB)`,
      );
    }

    const content = await fs.readFile(resolved);
    attachments.push({
      filename: path.basename(filePath),
      content,
      contentType: mimeTypeForName(path.basename(filePath)),
    });
  }

  return attachments;
}

/**
 * Render a message once, so the delivered mail and the copy filed in Sent (or
 * the draft left in Drafts) are the same bytes with the same Message-ID.
 *
 * `keepBcc` is for a draft: the sender still has to see who it was addressed to,
 * where a delivered message must not carry the Bcc header at all.
 */
export async function composeMessage(
  params: ComposeParams & { from: string },
  opts?: { keepBcc?: boolean },
): Promise<ComposedMessage> {
  const mailOptions: SendMailOptions = {
    from: params.from,
    to: params.to.map(sanitizeHeader).join(", "),
    cc: params.cc?.map(sanitizeHeader).join(", "),
    bcc: params.bcc?.map(sanitizeHeader).join(", "),
    replyTo: params.replyTo ? sanitizeHeader(params.replyTo) : undefined,
    inReplyTo: params.inReplyTo ? sanitizeHeader(params.inReplyTo) : undefined,
    references: params.references ? sanitizeHeader(params.references) : undefined,
    subject: sanitizeHeader(params.subject),
    text: params.body,
    html: params.bodyHtml ?? undefined,
  };

  if (params.attachmentPaths?.length && params.attachmentBaseDir) {
    mailOptions.attachments = await resolveAttachments(
      params.attachmentBaseDir,
      params.attachmentPaths,
    );
  }

  const date = new Date();
  const node = new MailComposer({ ...mailOptions, date }).compile();
  const messageId = node.messageId();
  const built = await node.build();

  return {
    messageId,
    raw: opts?.keepBcc ? withBccHeader(built, mailOptions.bcc) : built,
    date,
    mailOptions,
  };
}

/**
 * Put the Bcc header back into a message that stays in the account.
 *
 * The composer drops it from every message, because a delivered mail must not
 * name its blind recipients. A draft is read by its sender, who has to see who
 * it was addressed to before sending it on.
 */
function withBccHeader(raw: Buffer, bcc: SendMailOptions["bcc"]): Buffer {
  if (typeof bcc !== "string" || !bcc) return raw;
  return Buffer.concat([Buffer.from(`Bcc: ${bcc}\r\n`), raw]);
}
