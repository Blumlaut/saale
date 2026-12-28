import { NextResponse } from "next/server";
import { createReadStream } from "node:fs";
import fs from "fs/promises";
import { Readable } from "node:stream";
import { prisma } from "@/lib/db";
import { withSession } from "@/lib/chat/route";
import { resolveChatAccess } from "@/lib/cowork/access";
import { resolveImagePath } from "@/lib/image-attachment";

/**
 * GET /api/chat/attachments/:id. Serve a stored image attachment.
 *
 * Authenticates the user, checks they can reach the chat the attachment belongs
 * to, and serves the file with appropriate caching headers.
 */
export const GET = withSession<{ id: string }>(async ({ params: { id }, userId }) => {
  const attachment = await prisma.chatAttachment.findFirst({
    where: { storageId: id },
    select: {
      storageId: true,
      storagePath: true,
      mimeType: true,
      fileName: true,
      message: { select: { session: { select: { id: true } } } },
    },
  });

  if (!attachment) {
    return new NextResponse("Not found", { status: 404 });
  }

  // Any account that can reach the chat may read its attachments.
  const access = await resolveChatAccess(userId, attachment.message.session.id);
  if (!access) {
    return new NextResponse("Not found", { status: 404 });
  }

  // The bytes live in the workspace of the account the chat belongs to.
  const ownerId = access.ownerId;

  try {
    const fullPath = resolveImagePath(ownerId, attachment.storagePath);
    // Streamed: an attachment can be a snapshot of a gigabyte, and reading one
    // into a buffer to hand it back is an out-of-memory kill for the whole app.
    const stats = await fs.stat(fullPath);

    const headers: Record<string, string> = {
      "Content-Type": attachment.mimeType,
      "Cache-Control": "private, max-age=86400, immutable",
      "Content-Length": String(stats.size),
      // Attachments can be any file type the user uploaded. never let the
      // browser sniff the content into something executable.
      "X-Content-Type-Options": "nosniff",
    };

    // Non-images are downloads (avoids navigating away to a rendered file).
    if (!attachment.mimeType.startsWith("image/")) {
      headers["Content-Disposition"] = `attachment; filename="${attachment.fileName.replace(
        /["\\\r\n]/g,
        "_",
      )}"`;
    }

    const stream = Readable.toWeb(createReadStream(fullPath)) as ReadableStream<Uint8Array>;
    return new NextResponse(stream, { headers });
  } catch (err) {
    console.error(`Failed to read attachment ${attachment.storageId}:`, err);
    return new NextResponse("File not found", { status: 404 });
  }
});
