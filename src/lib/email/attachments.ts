import fs from "fs/promises";
import type { MailAttachment } from "@/types/mail";
import path from "path";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sanitizeFileName } from "@/lib/files/safe-name";
import { userWorkspacePath } from "@/lib/sandbox/workspace";

/** Workspace directory holding the bytes of mail attachments. */
export const MAIL_ATTACHMENTS_DIR = "mail-attachments";

/** One file a message carries, as the row stores it and the reader sees it. */
export type MailAttachmentMeta = MailAttachment;

/** What the parser hands over for one attachment. */
export interface ParsedAttachment {
  filename?: string | undefined;
  contentType?: string | undefined;
  contentId?: string | null | undefined;
  content: Buffer;
}

/** Which attachments to write to disk. */
export type WriteSelection = "all" | { filenames: Set<string> };

/** The column shape Prisma takes for the attachments list. */
export function attachmentsJson(list: MailAttachmentMeta[]): Prisma.InputJsonValue {
  return list as unknown as Prisma.InputJsonValue;
}

/** The directory a message's attachments live in, relative to the workspace. */
export function mailAttachmentDir(messageId: string): string {
  return `${MAIL_ATTACHMENTS_DIR}/${messageId}`;
}

/** The attachments a row holds, as this module wrote them. */
export function mailAttachmentsFrom(stored: unknown): MailAttachmentMeta[] {
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (entry): entry is MailAttachmentMeta =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as MailAttachmentMeta).filename === "string" &&
      typeof (entry as MailAttachmentMeta).size === "number",
  );
}

/**
 * Turn a parsed message's attachments into the list a row stores.
 *
 * Names and sizes are always read; `write` decides which files also land in the
 * workspace. An inline image lands with the body, since the body is what shows
 * it, and a message nobody has asked the rest of costs no disk.
 */
export async function collectMailAttachments(params: {
  userId: string;
  messageId: string;
  attachments: ParsedAttachment[];
  write?: WriteSelection;
}): Promise<MailAttachmentMeta[]> {
  const present = params.attachments.filter((attachment) => attachment.content?.length > 0);
  if (present.length === 0) return [];

  const wanted = params.write === "all" ? "all" : params.write?.filenames;
  const dir = path.join(userWorkspacePath(params.userId), mailAttachmentDir(params.messageId));
  const used = new Set<string>();
  const collected: MailAttachmentMeta[] = [];

  for (const [index, attachment] of present.entries()) {
    const filename = uniqueName(
      sanitizeFileName(attachment.filename?.trim() || `attachment-${index + 1}`),
      used,
    );
    used.add(filename);

    const writing =
      wanted === "all" || Boolean(wanted?.has(filename)) || Boolean(attachment.contentId);
    if (writing) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, filename), attachment.content);
    }

    collected.push({
      filename,
      contentType: attachment.contentType || "application/octet-stream",
      size: attachment.content.length,
      ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
      ...(writing ? { path: `${mailAttachmentDir(params.messageId)}/${filename}` } : {}),
    });
  }

  return collected;
}

/** A name no sibling has taken yet: "invoice.pdf", "invoice-2.pdf". */
function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) return name;

  const extension = path.extname(name);
  const base = extension ? name.slice(0, -extension.length) : name;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}${extension}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** Delete the attachment files of these messages, best-effort. */
export async function purgeMailAttachments(
  items: Array<{ userId: string; messageId: string }>,
): Promise<void> {
  await Promise.all(
    items.map(async (item) => {
      const dir = path.join(userWorkspacePath(item.userId), mailAttachmentDir(item.messageId));
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch (err) {
        console.error(`Failed to delete attachments of message ${item.messageId}:`, err);
      }
    }),
  );
}

/**
 * Delete synced messages and the attachment files that belonged to them.
 *
 * A row is the only thing that knows a message's attachments exist, so the
 * files go when the rows do.
 */
export async function deleteMessagesWithAttachments(params: {
  where: Prisma.EmailMessageWhereInput;
}): Promise<number> {
  const rows = await prisma.emailMessage.findMany({
    where: params.where,
    select: { id: true, account: { select: { userId: true } } },
  });
  if (rows.length === 0) return 0;

  const { count } = await prisma.emailMessage.deleteMany({ where: params.where });
  await purgeMailAttachments(
    rows.map((row) => ({ userId: row.account.userId, messageId: row.id })),
  );
  return count;
}
