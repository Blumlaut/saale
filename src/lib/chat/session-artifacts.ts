/**
 * The files a shared chat may show through the workspace-files route.
 *
 * A member is confined to the project's folders. The pictures a turn rendered,
 * the files its agent showed and the chat's own attachments sit outside those
 * folders in the owner's workspace, so each one is allowed by its own path.
 */

import { prisma } from "@/lib/db";
import { chatAttachmentAgentPath } from "@/lib/file-attachment";
import { resolveWithinRoot } from "@/lib/files/paths";
import { parseStoredToolCalls } from "./redact-tool-calls";
import { renderedImagePaths } from "./tool-meta";

/** Absolute paths of the artifacts a member may read for one chat. */
export async function sessionArtifactPaths(
  ownerId: string,
  ownerRoot: string,
  sessionId: string,
): Promise<string[]> {
  const [messages, attachments] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { sessionId, session: { userId: ownerId } },
      select: { toolCalls: true },
    }),
    prisma.chatAttachment.findMany({
      where: { message: { sessionId, session: { userId: ownerId } } },
      select: { fileName: true, storageId: true, storagePath: true },
    }),
  ]);

  const allowed = new Set<string>();
  const add = (candidate: string) => {
    const resolved = resolveWithinRoot(ownerRoot, candidate);
    if (resolved.inside) allowed.add(resolved.path);
  };

  for (const message of messages) {
    for (const rendered of renderedImagePaths(message.toolCalls)) add(rendered);
    for (const call of parseStoredToolCalls(message.toolCalls)) {
      if (call.name !== "show_file") continue;
      const filePath = call.args.filePath;
      if (typeof filePath !== "string" || !filePath) continue;
      add(filePath);
      if (!filePath.startsWith("/")) add(`${ownerRoot}/${filePath}`);
    }
  }
  for (const attachment of attachments) {
    add(attachment.storagePath);
    add(chatAttachmentAgentPath(ownerRoot, attachment.fileName, attachment.storageId));
  }
  return [...allowed];
}
