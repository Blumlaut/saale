/**
 * Turning the composer's staged uploads into chat attachments.
 *
 * A request names its files by upload id; every one has to be adopted before
 * the message or command runs, and its validation failure is the composer's to
 * fix by sending the file again.
 */

import {
  adoptChatUpload,
  validateChatAttachment,
  type AdoptedChatFile,
  type ChatAttachmentRef,
  type StoredChatFile,
} from "@/lib/file-attachment";
import { FileNotFoundError, FileUploadError } from "@/lib/files/errors";
import { chatStagingRoot } from "@/lib/files/targets";

/** A staged upload that became a chat attachment, with the name the user gave it. */
export interface AdoptedChatAttachment {
  stored: StoredChatFile;
  /** Absolute path in the agent workspace. */
  agentPath: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export type AdoptChatAttachmentsResult =
  { ok: true; attachments: AdoptedChatAttachment[] } | { ok: false; error: string };

/** Adopt a request's staged uploads under the staging root of the chat's project. */
export async function adoptRequestAttachments(
  userId: string,
  projectId: string | null,
  refs: readonly ChatAttachmentRef[],
): Promise<AdoptChatAttachmentsResult> {
  const stagingRoot = refs.length > 0 ? await chatStagingRoot(userId, projectId) : undefined;
  return adoptChatAttachments(userId, refs, stagingRoot ? { stagingRoot } : {});
}

/** Adopt every staged upload a request names, or name the first one refused. */
export async function adoptChatAttachments(
  userId: string,
  refs: readonly ChatAttachmentRef[],
  options: { stagingRoot?: string } = {},
): Promise<AdoptChatAttachmentsResult> {
  const attachments: AdoptedChatAttachment[] = [];
  for (const ref of refs) {
    const error = validateChatAttachment(ref);
    if (error) return { ok: false, error };

    let adopted: AdoptedChatFile;
    try {
      adopted = await adoptChatUpload(userId, ref, options);
    } catch (err) {
      // A staged upload that is gone or short is the composer's mistake to fix
      // by sending the file again, not a server fault.
      if (err instanceof FileNotFoundError || err instanceof FileUploadError) {
        return { ok: false, error: `${ref.fileName}: ${err.message}` };
      }
      throw err;
    }

    attachments.push({
      stored: adopted.stored,
      agentPath: adopted.agentPath,
      fileName: ref.fileName,
      mimeType: ref.mimeType,
      size: ref.size,
    });
  }
  return { ok: true, attachments };
}
