/**
 * Which attachment files a delete may remove.
 *
 * A fork copies a message's attachments as rows pointing at the same file, so
 * the file belongs to whichever chats still name it. Removing the row being
 * deleted is what stops it counting.
 */

import { prisma } from "@/lib/db";

export interface AttachmentPathsToDelete {
  userId: string;
  /** The paths the deleted rows pointed at. */
  paths: readonly string[];
  /** The chat that is going away, so its own rows stop counting as references. */
  excluded: { sessionId: string };
}

/** The paths among `paths` that no chat outside `excluded` holds. */
export async function attachmentPathsToDelete(options: AttachmentPathsToDelete): Promise<string[]> {
  const { userId, paths, excluded } = options;
  if (paths.length === 0) return [];

  const elsewhere = await prisma.chatAttachment.findMany({
    where: {
      storagePath: { in: [...paths] },
      message: { sessionId: { not: excluded.sessionId }, session: { userId } },
    },
    select: { storagePath: true },
  });

  const held = new Set(elsewhere.map((attachment) => attachment.storagePath));
  return paths.filter((path) => !held.has(path));
}
