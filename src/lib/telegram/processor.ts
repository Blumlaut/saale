import { createBot, startTypingIndicator } from "./client";
import { expandPromptInChat } from "@/lib/prompts/chat";
import { resolveOrStartTelegramTarget } from "./routing";
import { runRoutedTelegramMessage } from "./routed-run";
import { buildQuotedContext, type QuotedMessageContext } from "./reply-context";
import { beginTelegramRun, clearTelegramRun, isLatestMessage } from "./session-registry";
import {
  downloadAndProcessTelegramFile,
  buildFilePromptText,
  transcribeTelegramVoice,
  type ProcessedFile,
  type TelegramFileInfo,
} from "./files";
import { withChatLock } from "./chat-lock";
import { setActiveTelegramSession } from "./links";

/**
 * Process an incoming Telegram message.
 *
 * The message runs in the Saale chat it continues, on that chat's own pooled
 * agent, so the phone and the browser share one transcript. Photos are passed to
 * the vision model, documents are saved into the chat's workspace and named in
 * the prompt, and a voice note is saved the same way and transcribed.
 */
export async function processTelegramMessage(params: ProcessTelegramMessageParams): Promise<void> {
  // One run per chat: two overlapping runs share a transcript directory and can
  // both create the chat's session (see `withChatLock`). Latest message wins
  // a run superseded by a newer message bails out at its checkpoints instead
  // of running to completion (see `isLatestMessage`).
  return withChatLock(`${params.userId}:${params.telegramChatId}`, async () => {
    try {
      await runTelegramMessage(params);
    } finally {
      // The run is fully settled (success, error, abort, or supersession).
      // interruptTelegramChat() awaits this promise, so every exit path
      // including a setup failure before the run registers. must resolve it.
      params.processingDone?.resolve();
    }
  });
}

interface ProcessTelegramMessageParams {
  processingDone?: { resolve: () => void };
  /** This message's sequence for its chat. the run drops out if a newer message supersedes it. */
  messageSeq: number;
  /** Settles when this run has fully settled. registered for interrupt waits. */
  donePromise?: Promise<void>;
  userId: string;
  encryptedToken: string;
  telegramChatId: bigint;
  telegramUserId: bigint;
  messageText: string;
  messageCaption?: string | undefined;
  fileInfo?: TelegramFileInfo | undefined;
  messageThreadId?: number | undefined;
  replyToMessageId?: number | undefined;
  /** The message the user quote-replied to, when they used Telegram's reply feature. */
  replyToQuoted?: QuotedMessageContext | undefined;
}

/** The phone's working signal, or null when the client cannot start one. */
function startTyping(encryptedToken: string, chatId: bigint): (() => void) | null {
  try {
    return startTypingIndicator(encryptedToken, chatId);
  } catch (err) {
    console.error("Failed to show the Telegram typing indicator:", err);
    return null;
  }
}

/** The body of `processTelegramMessage`, run exclusively per chat. */
async function runTelegramMessage(params: ProcessTelegramMessageParams): Promise<void> {
  const {
    userId,
    encryptedToken,
    telegramChatId,
    messageText,
    messageCaption,
    fileInfo,
    replyToMessageId,
    replyToQuoted,
    messageSeq,
    donePromise,
  } = params;

  // Register this run as the chat's active run BEFORE the slow setup below.
  // an incoming message must be able to supersede the run even while the Pi
  // session does not exist yet.
  beginTelegramRun(userId, telegramChatId, donePromise ?? new Promise<void>(() => {}));

  // Latest message wins: a newer message for this chat arrived while we were
  // waiting for the chat lock. Drop this run before doing any work.
  if (!isLatestMessage(userId, telegramChatId, messageSeq)) {
    console.warn(
      `Dropping superseded Telegram message (seq ${messageSeq}, msg ${replyToMessageId}, chat ${telegramChatId})`,
    );
    clearTelegramRun(userId, telegramChatId);
    return;
  }

  // 1. Which chat does this message continue? A reply goes back to the chat
  //    that sent the message it answers, otherwise to the chat this
  //    conversation is in. With neither it starts a chat.
  const target = await resolveOrStartTelegramTarget({
    userId,
    telegramChatId,
    replyToMessageId: replyToQuoted ? BigInt(replyToQuoted.messageId) : null,
  });

  // Remember where this conversation is, so the next message that answers
  // nothing continues the same chat.
  await setActiveTelegramSession(userId, target.sessionId).catch((err) => {
    console.error(`Failed to remember the active Telegram chat for ${userId}:`, err);
  });

  // 2. Download and process any attached file. A voice note is transcribed here
  //    too, which takes long enough that the phone needs the working signal
  //    before the run can give it one.
  let processedFile: ProcessedFile | undefined;
  let transcript: string | null = null;
  let promptText = messageText || messageCaption || "";

  const stopTyping = fileInfo ? startTyping(encryptedToken, telegramChatId) : null;
  try {
    if (fileInfo) {
      const telegramBot = createBot(encryptedToken);

      try {
        processedFile = await downloadAndProcessTelegramFile(telegramBot, userId, fileInfo);
      } catch (err) {
        console.error(`Failed to download Telegram file:`, err);
        // Continue without the file. the text/caption is still processed
      }

      if (processedFile?.audio) {
        transcript = await transcribeTelegramVoice(processedFile).catch((err: unknown) => {
          console.error(`Failed to transcribe the Telegram voice note:`, err);
          return null;
        });
      }
    }
  } finally {
    stopTyping?.();
  }

  // A `/name` that names one of the chat's prompts becomes its content here,
  // before the file's reference lines are appended, so the arguments stay the
  // user's own words.
  promptText = await expandPromptInChat({
    userId,
    sessionId: target.sessionId,
    text: promptText,
  });

  // A voice note's words are the message it carries. Kept out of the prompt
  // expansion above, so a spoken "/name" stays the user's own words.
  if (transcript) promptText = promptText ? `${transcript}\n${promptText}` : transcript;

  // Build final prompt text (caption + file description for media messages)
  if (processedFile) {
    const filePromptText = buildFilePromptText(processedFile);
    promptText = promptText ? `${promptText}\n${filePromptText}` : filePromptText;
  }

  // A quote joins the message, so the transcript shows what the user answered
  // and the agent reads it as context.
  const quotedContext = buildQuotedContext(replyToQuoted);
  const content = quotedContext ? `${quotedContext}\n\n${promptText}` : promptText;

  // 3. Run it on that chat's own pooled agent, the same one the web UI
  //    prompts, so both surfaces share one transcript and one set of settings.
  await runRoutedTelegramMessage({
    userId,
    encryptedToken,
    telegramChatId,
    sessionId: target.sessionId,
    promptText,
    content,
    ...(processedFile?.imageData ? { imageData: processedFile.imageData } : {}),
    ...(processedFile?.filePath ? { document: processedFile } : {}),
    ...(replyToMessageId != null ? { replyToMessageId } : {}),
    messageSeq,
    donePromise: donePromise ?? new Promise<void>(() => {}),
  });
}
