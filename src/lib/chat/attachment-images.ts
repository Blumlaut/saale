/**
 * Vision content for a message's image attachments. Non-image files are named
 * by path in the message content instead.
 */

import { readImageAsBase64 } from "@/lib/image-attachment";
import type { ImageContent } from "@/lib/pi/message-replay";

/** A failing read is logged and skipped, never the whole message. */
export async function loadAttachmentImages(
  userId: string,
  attachments: readonly { storagePath: string; mimeType: string }[],
  label: string,
): Promise<ImageContent[]> {
  const images: ImageContent[] = [];
  for (const att of attachments) {
    if (!att.mimeType.startsWith("image/")) continue;
    try {
      const { data, mimeType } = await readImageAsBase64(userId, att.storagePath);
      images.push({ type: "image" as const, data, mimeType });
    } catch (err) {
      console.error(`Failed to load image for ${label}:`, err);
    }
  }
  return images;
}
