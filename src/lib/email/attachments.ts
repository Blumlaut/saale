import fs from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { sanitizeFileName } from "@/lib/files/safe-name";
import { userWorkspacePath } from "@/lib/sandbox/workspace";

/** Workspace directory holding the bytes of mail attachments. */
export const MAIL_ATTACHMENTS_DIR = "mail-attachments";

/** An attachment as the app reports it and the agent reaches it. */
export interface MailAttachmentMeta {
  filename: string;
  contentType: string;
  size: number;
  /** Path relative to the user's workspace, where the bytes sit. */
  path: string;
}

/** What the parser hands over for one attachment. */
export interface ParsedAttachment {
  filename?: string | undefined;
  contentType?: string | undefined;
  content: Buffer;
}

/** The column shape Prisma takes for the attachments list. */
export function attachmentsJson(list: MailAttachmentMeta[]): Prisma.InputJsonValue {
  return list as unknown as Prisma.InputJsonValue;
}

/** The directory a message's attachments live in, relative to the workspace. */
export function mailAttachmentDir(messageId: string): string {
  return `${MAIL_ATTACHMENTS_DIR}/${messageId}`;
}

/**
 * Write a message's attachments into the user's workspace and describe them.
 *
 * The bytes land where the agent's file tools and the file browser already
 * look, one directory per message, so an attachment can be read, passed on to
 * a reply or downloaded without another IMAP round trip.
 */
export async function saveMailAttachments(params: {
  userId: string;
  messageId: string;
  attachments: ParsedAttachment[];
}): Promise<MailAttachmentMeta[]> {
  const withBytes = params.attachments.filter((attachment) => attachment.content?.length > 0);
  if (withBytes.length === 0) return [];

  const dir = path.join(userWorkspacePath(params.userId), mailAttachmentDir(params.messageId));
  await fs.mkdir(dir, { recursive: true });

  const used = new Set<string>();
  const saved: MailAttachmentMeta[] = [];

  for (const [index, attachment] of withBytes.entries()) {
    const filename = attachment.filename?.trim() || `attachment-${index + 1}`;
    const name = uniqueName(sanitizeFileName(filename), used);
    await fs.writeFile(path.join(dir, name), attachment.content);
    used.add(name);
    saved.push({
      filename,
      contentType: attachment.contentType || "application/octet-stream",
      size: attachment.content.length,
      path: `${mailAttachmentDir(params.messageId)}/${name}`,
    });
  }

  return saved;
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
