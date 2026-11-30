import type { TelegramFileInfo } from "./files";

/** What a Telegram message carries that the bot can act on. */
export interface TelegramMessageContent {
  text?: string | undefined;
  caption?: string | undefined;
  fileInfo?: TelegramFileInfo | undefined;
}

/** Telegram voice notes are OGG/Opus, and the update does not name a file. */
const VOICE_MIME_TYPE = "audio/ogg";

/**
 * Extract processable content from a Telegram message.
 *
 * Handles text, photo, document and voice messages. A voice note's file name is
 * built from the chat and message it arrived in, because Telegram sends none and
 * two notes would otherwise share a name in the workspace.
 */
export function extractMessageContent(
  message: Record<string, unknown>,
): TelegramMessageContent | null {
  if (!message) return null;

  // Text messages
  if (message.text) {
    return { text: message.text as string };
  }

  // Photo messages. use the largest available size
  if (message.photo && Array.isArray(message.photo) && message.photo.length > 0) {
    const photos = message.photo as Array<{
      file_id: string;
      width: number;
      height: number;
      file_size?: number | undefined;
    }>;
    const largest = photos[photos.length - 1];
    if (!largest) return null;
    return {
      caption: (message.caption as string) ?? undefined,
      fileInfo: {
        fileId: largest.file_id,
        width: largest.width,
        height: largest.height,
        fileSize: largest.file_size ?? undefined,
        mimeType: "image/jpeg", // Telegram photos are always JPEG
      },
    };
  }

  // Document messages (files sent as documents)
  if (message.document) {
    const doc = message.document as {
      file_id: string;
      file_name?: string | undefined;
      mime_type?: string | undefined;
      file_size?: number | undefined;
    };
    return {
      caption: (message.caption as string) ?? undefined,
      fileInfo: {
        fileId: doc.file_id,
        fileName: doc.file_name ?? undefined,
        mimeType: doc.mime_type ?? undefined,
        fileSize: doc.file_size ?? undefined,
      },
    };
  }

  // Voice messages, which are recorded speech with no name of their own
  if (message.voice) {
    const voice = message.voice as {
      file_id?: string | undefined;
      mime_type?: string | undefined;
      file_size?: number | undefined;
    };
    // Without an id there is nothing to fetch
    if (!voice.file_id) return null;
    const chat = message.chat as { id?: number } | undefined;
    return {
      fileInfo: {
        fileId: voice.file_id,
        fileName: `voice_${chat?.id ?? "chat"}_${String(message.message_id)}.ogg`,
        mimeType: voice.mime_type ?? VOICE_MIME_TYPE,
        fileSize: voice.file_size ?? undefined,
      },
    };
  }

  return null;
}
