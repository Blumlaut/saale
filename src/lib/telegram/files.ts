import path from "path";
import type { Bot, Context } from "grammy";
import type { ImageContent } from "@earendil-works/pi-ai";
import { SHOW_FILE_TOOL_NAME } from "@/lib/pi/tools/chat-tools";
import { readWorkspaceFile } from "@/lib/files/workspace-file";
import { writeWorkspaceFile } from "@/lib/sandbox/workspace";
import { sendTelegramFile } from "./client";
import { prisma } from "@/lib/db";
import { voiceConfig } from "@/lib/voice/config";
import { transcribeRecording } from "@/lib/voice/transcribe";
import { newId } from "@/lib/ids";

/** Workspace-relative directory where Telegram documents are stored */
export const TELEGRAM_FILES_DIR = "telegram_files";

/** Allowed MIME types that can be passed as images to the vision model */
const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
  "image/avif",
]);

/** Max file size for Telegram downloads (20MB per Telegram API limit) */
const MAX_TELEGRAM_FILE_BYTES = 20 * 1024 * 1024;

/**
 * File metadata extracted from a Telegram message (photo, document, etc.).
 */
export interface TelegramFileInfo {
  /** File ID from Telegram (used to download) */
  fileId: string;
  /** Original file name (may be undefined for photos) */
  fileName?: string | undefined;
  /** MIME type (may be undefined for photos) */
  mimeType?: string | undefined;
  /** File size in bytes */
  fileSize?: number | undefined;
  /** Width of the media */
  width?: number | undefined;
  /** Height of the media */
  height?: number | undefined;
}

/**
 * Result of downloading and processing a Telegram file.
 */
export interface ProcessedFile {
  /** Base64-encoded image data (for image files) */
  imageData?: ImageContent;
  /** Path the agent can access (container path when terminal is configured, local path otherwise) */
  filePath?: string;
  /** File size in bytes (for document files) */
  size?: number;
  /** MIME type */
  mimeType: string;
  /** Original file name */
  fileName: string;
  /** A recording's bytes, kept long enough to transcribe it once it is saved */
  audio?: Buffer | undefined;
}

/**
 * Record a document or voice note sent through Telegram against the message it
 * arrived with, so the workspace cleanup helpers can find it later.
 *
 * Images are base64-only and never land on disk, so they have nothing to record.
 */
export async function recordTelegramDocumentAttachment(params: {
  messageId: string;
  file: ProcessedFile;
}): Promise<void> {
  const { messageId, file } = params;
  if (!file.filePath) return;

  // Relative to the user workspace (the terminal home when Open Terminal is
  // configured) so the workspace-files endpoint can locate it.
  const relativePath = path.join(TELEGRAM_FILES_DIR, path.basename(file.filePath));

  await prisma.chatAttachment.create({
    data: {
      id: newId(),
      messageId,
      storageId: newId(),
      fileName: file.fileName,
      mimeType: file.mimeType,
      size: file.size ?? 0,
      storagePath: relativePath,
    },
  });
}

/**
 * Download a file from Telegram's CDN and process it.
 *
 * For image files: returns base64 data ready for the vision model.
 * For documents and voice notes: saves the file into the user's workspace and
 * returns the absolute path, which is the same string the agent's tools and the
 * container see. A voice note also keeps its bytes, so the caller can transcribe
 * what it just downloaded.
 */
export async function downloadAndProcessTelegramFile(
  bot: Bot<Context>,
  userId: string,
  fileInfo: TelegramFileInfo,
): Promise<ProcessedFile> {
  // Get file info from Telegram API
  const file = await bot.api.getFile(fileInfo.fileId);

  // Download the file
  const downloadUrl = `https://api.telegram.org/file/bot${bot.token}/${file.file_path}`;
  const response = await fetch(downloadUrl);

  if (!response.ok) {
    throw new Error(`Failed to download Telegram file: ${response.status} ${response.statusText}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());

  if (buffer.length > MAX_TELEGRAM_FILE_BYTES) {
    throw new Error(`Telegram file too large: ${(buffer.length / 1024 / 1024).toFixed(1)}MB`);
  }

  const mimeType = fileInfo.mimeType ?? "application/octet-stream";
  const fileName = fileInfo.fileName ?? `telegram_${file.file_id}.dat`;

  // For image files, return as base64 for the vision model
  if (IMAGE_MIME_TYPES.has(mimeType)) {
    return {
      imageData: {
        type: "image",
        data: buffer.toString("base64"),
        mimeType,
      },
      mimeType,
      fileName,
    };
  }

  // Sanitize file name so it cannot escape the destination directory
  const safeName = path.basename(fileName.replace(/[^a-zA-Z0-9._-]/g, "_"));

  const filePath = await writeWorkspaceFile(userId, `${TELEGRAM_FILES_DIR}/${safeName}`, buffer);

  // A recording keeps its bytes, so the caller can transcribe it once the file
  // is saved.
  if (mimeType.startsWith("audio/")) {
    return { filePath, size: buffer.length, mimeType, fileName, audio: buffer };
  }

  return { filePath, size: buffer.length, mimeType, fileName };
}

/**
 * Turn a saved voice note into words.
 *
 * Null when there are none to be had: no transcription server on this instance,
 * a request that failed, or silence. The file still reaches the agent and is
 * named in the prompt.
 */
export async function transcribeTelegramVoice(file: ProcessedFile): Promise<string | null> {
  if (!file.audio) return null;

  const config = await voiceConfig();
  if (!config) {
    console.warn(`Not transcribing "${file.fileName}": this instance has no voice server`);
    return null;
  }

  const recording = new File([new Uint8Array(file.audio)], file.fileName, {
    type: file.mimeType,
  });
  const result = await transcribeRecording(recording, config);
  if (!result.ok) {
    console.error(
      `Could not transcribe the Telegram voice note "${file.fileName}": ${result.failure}`,
    );
    return null;
  }

  return result.text;
}

/**
 * Build a text description for a file attachment to include in the prompt.
 *
 * Media captions arrive as the message's own text (`messageCaption`), so the
 * description covers the attachment only. appending the caption here would
 * repeat it in the prompt.
 */
export function buildFilePromptText(processedFile: ProcessedFile): string {
  if (processedFile.imageData) {
    return `[Image attached: ${processedFile.fileName} (${processedFile.mimeType})]`;
  }

  if (processedFile.filePath) {
    const kind = processedFile.audio ? "Voice message" : "File";
    return `[${kind} attached: ${processedFile.fileName} (${processedFile.mimeType}) at ${processedFile.filePath}]`;
  }

  return "";
}

/** The file a `show_file` call sent the user, or null for another tool's call. */
export function sharedFileFromToolCall(
  toolName: string,
  args: unknown,
): { filePath: string; description?: string } | null {
  if (toolName !== SHOW_FILE_TOOL_NAME) return null;

  const { filePath, description } = (args ?? {}) as { filePath?: unknown; description?: unknown };
  if (typeof filePath !== "string" || !filePath) return null;

  return {
    filePath,
    ...(typeof description === "string" && description ? { description } : {}),
  };
}

/** A workspace file on its way to a Telegram chat. */
export interface TelegramWorkspaceFile {
  /** Path inside the user's workspace, or the chat's worktree. */
  filePath: string;
  /** Text under the file on the phone; the file's own name when omitted. */
  caption?: string | undefined;
}

/** What became of one file a delivery was asked to carry. */
export interface TelegramFileDelivery {
  filePath: string;
  /* The name the phone sees, which is the found file's when the read worked. */
  fileName: string;
  ok: boolean;
  /** Why it did not arrive, safe to show in a tool result. */
  error?: string;
}

/**
 * Upload workspace files to a Telegram chat.
 *
 * Images go out as photos and everything else as a document (see
 * `sendTelegramFile`). One unreadable or oversized file does not cost the
 * others, so each is reported on its own: a caller that asked for three files
 * has to be able to say which one the user is missing.
 */
export async function sendWorkspaceFilesToTelegram(params: {
  userId: string;
  encryptedToken: string;
  chatId: bigint;
  files: readonly TelegramWorkspaceFile[];
  /** The chat the files belong to, so a relative path resolves against its worktree. */
  session?: string | undefined;
}): Promise<{ messageIds: number[]; files: TelegramFileDelivery[] }> {
  const { userId, encryptedToken, chatId, files, session } = params;

  const messageIds: number[] = [];
  const delivered: TelegramFileDelivery[] = [];

  for (const { filePath, caption } of files) {
    try {
      const file = await readWorkspaceFile(userId, filePath, { session });
      const messageId = await sendTelegramFile(encryptedToken, chatId, file, {
        caption: caption?.trim() || file.fileName,
      });
      messageIds.push(messageId);
      delivered.push({ filePath, fileName: file.fileName, ok: true });
    } catch (err) {
      console.error(`Failed to send workspace file "${filePath}" to Telegram chat ${chatId}:`, err);
      delivered.push({
        filePath,
        fileName: path.basename(filePath),
        ok: false,
        error: err instanceof Error ? err.message : "Telegram rejected the file",
      });
    }
  }

  return { messageIds, files: delivered };
}

/**
 * Send a file the agent showed with `show_file` to the user's Telegram chat.
 *
 * The web UI fetches the file on demand from the workspace; a phone has no such
 * client, so the bytes go with the answer instead. A failure is a logged
 * warning: the run is past the tool call that produced the file, and the
 * question of whether it could be uploaded must not fail the answer's text too.
 */
export async function sendSharedFileToTelegram(params: {
  userId: string;
  encryptedToken: string;
  telegramChatId: bigint;
  filePath: string;
  description?: string | undefined;
  /** The chat the run belongs to, so a relative path resolves against its worktree. */
  session?: string | undefined;
}): Promise<void> {
  const { userId, encryptedToken, telegramChatId, filePath, description, session } = params;

  await sendWorkspaceFilesToTelegram({
    userId,
    encryptedToken,
    chatId: telegramChatId,
    files: [{ filePath, caption: description }],
    session,
  });
}
