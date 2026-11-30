import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The processor's own work is small now: it decides which chat a message
 * continues, downloads any attachment, and hands both to `runRoutedTelegramMessage`.
 * The run itself is covered by `routed-run.test.ts`; here the run is stubbed so
 * the routing, the prompt text and the refusal can be asserted directly.
 *
 * `./chat-lock` and `./session-registry` are real. the burst rule (a message
 * superseded by a newer one does nothing) lives there.
 */

const h = vi.hoisted(() => ({
  resolveOrStartTelegramTarget: vi.fn(),
  runRoutedTelegramMessage: vi.fn(),
  sendTelegramMessage: vi.fn(),
  createBot: vi.fn(),
  startTypingIndicator: vi.fn().mockReturnValue(() => {}),
  downloadAndProcessTelegramFile: vi.fn(),
  setActiveTelegramSession: vi.fn(),
  voiceConfig: vi.fn(),
  transcribeRecording: vi.fn(),
}));

// `./files` is imported for its real `buildFilePromptText`, and it pulls in the
// db module; an empty stub keeps any import-time query out of the test.
vi.mock("@/lib/db", () => ({ prisma: {} }));

vi.mock("@/lib/telegram/routing", () => ({
  resolveOrStartTelegramTarget: (...args: unknown[]) => h.resolveOrStartTelegramTarget(...args),
}));

vi.mock("@/lib/telegram/routed-run", () => ({
  runRoutedTelegramMessage: (...args: unknown[]) => h.runRoutedTelegramMessage(...args),
}));

vi.mock("@/lib/telegram/client", () => ({
  createBot: (...args: unknown[]) => h.createBot(...args),
  sendTelegramMessage: (...args: unknown[]) => h.sendTelegramMessage(...args),
  startTypingIndicator: (...args: unknown[]) => h.startTypingIndicator(...args),
}));

vi.mock("@/lib/voice/config", () => ({ voiceConfig: () => h.voiceConfig() }));

vi.mock("@/lib/voice/transcribe", () => ({
  transcribeRecording: (...args: unknown[]) => h.transcribeRecording(...args),
}));

vi.mock("@/lib/telegram/links", () => ({
  setActiveTelegramSession: (...args: unknown[]) => h.setActiveTelegramSession(...args),
}));

// Keep `buildFilePromptText` real. the caption formatting is part of what is
// asserted below.
vi.mock("@/lib/telegram/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telegram/files")>()),
  downloadAndProcessTelegramFile: (...args: unknown[]) => h.downloadAndProcessTelegramFile(...args),
}));

import { nextMessageSeq } from "@/lib/telegram/session-registry";
import { processTelegramMessage } from "@/lib/telegram/processor";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const USER = "user-1";
const TOKEN = "token-1";

let chatCounter = 0;
function nextChatId(): bigint {
  return BigInt(1000 + ++chatCounter);
}

function params(chatId: bigint, overrides: Record<string, unknown> = {}) {
  let resolve!: () => void;
  const donePromise = new Promise<void>((r) => {
    resolve = r;
  });

  return {
    userId: USER,
    encryptedToken: TOKEN,
    telegramChatId: chatId,
    telegramUserId: BigInt(42),
    messageText: "hello",
    messageSeq: nextMessageSeq(USER, chatId),
    processingDone: { resolve },
    donePromise,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.resolveOrStartTelegramTarget.mockResolvedValue({ sessionId: "sess-active", via: "active" });
  h.runRoutedTelegramMessage.mockResolvedValue(undefined);
  h.sendTelegramMessage.mockResolvedValue([1]);
  h.downloadAndProcessTelegramFile.mockResolvedValue(undefined);
  h.setActiveTelegramSession.mockResolvedValue(undefined);
});

// ─── Routing ────────────────────────────────────────────────────────────────

describe("processTelegramMessage  routing", () => {
  it("runs the message in the chat it continues", async () => {
    const chatId = nextChatId();

    await processTelegramMessage(params(chatId, { replyToMessageId: 11 }));

    expect(h.resolveOrStartTelegramTarget).toHaveBeenCalledWith({
      userId: USER,
      telegramChatId: chatId,
      replyToMessageId: null,
    });
    expect(h.runRoutedTelegramMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER,
        telegramChatId: chatId,
        sessionId: "sess-active",
        promptText: "hello",
        content: "hello",
        replyToMessageId: 11,
      }),
    );
  });

  it("remembers the chat so the next message continues it", async () => {
    await processTelegramMessage(params(nextChatId()));

    expect(h.setActiveTelegramSession).toHaveBeenCalledWith(USER, "sess-active");
  });

  it("quotes the replied-to message into the transcript", async () => {
    const chatId = nextChatId();

    await processTelegramMessage(
      params(chatId, {
        messageText: "why did that fail?",
        replyToQuoted: { messageId: 9, text: "Deploy failed", fromBot: true, fromName: "Saale" },
      }),
    );

    expect(h.resolveOrStartTelegramTarget).toHaveBeenCalledWith(
      expect.objectContaining({ replyToMessageId: BigInt(9) }),
    );

    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as {
      promptText: string;
      content: string;
    };
    // The chat is named from the user's words, the message keeps the quote.
    expect(call.promptText).toBe("why did that fail?");
    expect(call.content).toBe(
      "Replying to Saale in Telegram:\n> Deploy failed\n\nwhy did that fail?",
    );
  });

  it("keeps the quote when the reply routes into the chat that sent it", async () => {
    h.resolveOrStartTelegramTarget.mockResolvedValue({ sessionId: "sess-source", via: "reply" });

    await processTelegramMessage(
      params(nextChatId(), {
        messageText: "why did that fail?",
        replyToQuoted: { messageId: 9, text: "Deploy failed", fromBot: true, fromName: "Saale" },
      }),
    );

    expect(h.runRoutedTelegramMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "sess-source",
        content: "Replying to Saale in Telegram:\n> Deploy failed\n\nwhy did that fail?",
      }),
    );
  });

  it("runs in the chat a message started when it continues none", async () => {
    h.resolveOrStartTelegramTarget.mockResolvedValue({ sessionId: "sess-new", via: "new" });

    await processTelegramMessage(params(nextChatId()));

    expect(h.runRoutedTelegramMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess-new" }),
    );
    expect(h.setActiveTelegramSession).toHaveBeenCalledWith(USER, "sess-new");
  });
});

// ─── Attachments ────────────────────────────────────────────────────────────

describe("processTelegramMessage  attachments", () => {
  it("keeps the caption once and passes the image to the run", async () => {
    const chatId = nextChatId();
    const imageData = { type: "image" as const, data: "QUJD", mimeType: "image/jpeg" };
    h.downloadAndProcessTelegramFile.mockResolvedValue({
      imageData,
      mimeType: "image/jpeg",
      fileName: "tyres.jpg",
    });

    await processTelegramMessage(
      params(chatId, {
        messageText: "",
        messageCaption: "do the rear tyres fit?",
        fileInfo: { fileId: "f1", mimeType: "image/jpeg" },
      }),
    );

    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as {
      promptText: string;
      imageData: unknown;
      document?: unknown;
    };
    // The caption once, then the attachment note the agent needs to look at it.
    expect(call.promptText).toBe(
      "do the rear tyres fit?\n[Image attached: tyres.jpg (image/jpeg)]",
    );
    expect(call.imageData).toEqual(imageData);
    expect(call.document).toBeUndefined();
  });

  it("names a saved document in the prompt and hands it to the run", async () => {
    const chatId = nextChatId();
    const document = {
      filePath: "/tmp/workspace/report.pdf",
      fileName: "report.pdf",
      mimeType: "application/pdf",
      size: 10,
    };
    h.downloadAndProcessTelegramFile.mockResolvedValue(document);

    await processTelegramMessage(
      params(chatId, {
        messageText: "",
        messageCaption: "summarise this",
        fileInfo: { fileId: "f2", mimeType: "application/pdf" },
      }),
    );

    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as {
      promptText: string;
      document?: unknown;
    };
    expect(call.promptText).toContain("summarise this");
    expect(call.promptText).toContain("report.pdf");
    expect(call.document).toEqual(document);
  });

  it("still runs the text when the download fails", async () => {
    const chatId = nextChatId();
    h.downloadAndProcessTelegramFile.mockRejectedValue(new Error("telegram 502"));

    await processTelegramMessage(
      params(chatId, {
        messageText: "what is this?",
        fileInfo: { fileId: "f3", mimeType: "application/pdf" },
      }),
    );

    expect(h.runRoutedTelegramMessage).toHaveBeenCalledWith(
      expect.objectContaining({ promptText: "what is this?" }),
    );
  });

  it("answers a voice note with its transcript and names the saved file", async () => {
    const chatId = nextChatId();
    const note = {
      filePath: "/tmp/workspace/voice_1_42.ogg",
      fileName: "voice_1_42.ogg",
      mimeType: "audio/ogg",
      size: 20,
      audio: Buffer.from("ogg"),
    };
    h.downloadAndProcessTelegramFile.mockResolvedValue(note);
    h.voiceConfig.mockResolvedValue({ url: "http://voice:8000", model: "m", language: null });
    h.transcribeRecording.mockResolvedValue({ ok: true, text: "erinner mich an die rechnung" });

    await processTelegramMessage(
      params(chatId, { messageText: "", fileInfo: { fileId: "v1", mimeType: "audio/ogg" } }),
    );

    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as {
      promptText: string;
      content: string;
      document?: unknown;
    };
    expect(call.promptText).toBe(
      "erinner mich an die rechnung\n[Voice message attached: voice_1_42.ogg (audio/ogg) at /tmp/workspace/voice_1_42.ogg]",
    );
    expect(call.content).toBe(call.promptText);
    expect(call.document).toEqual(note);
  });

  it("still hands the file over when the transcription server is off", async () => {
    const chatId = nextChatId();
    h.downloadAndProcessTelegramFile.mockResolvedValue({
      filePath: "/tmp/workspace/voice_1_42.ogg",
      fileName: "voice_1_42.ogg",
      mimeType: "audio/ogg",
      size: 20,
      audio: Buffer.from("ogg"),
    });
    h.voiceConfig.mockResolvedValue(null);

    await processTelegramMessage(
      params(chatId, { messageText: "", fileInfo: { fileId: "v1", mimeType: "audio/ogg" } }),
    );

    expect(h.runRoutedTelegramMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        promptText:
          "[Voice message attached: voice_1_42.ogg (audio/ogg) at /tmp/workspace/voice_1_42.ogg]",
      }),
    );
    expect(h.transcribeRecording).not.toHaveBeenCalled();
  });

  it("keeps the phone's working signal on while the recording is transcribed", async () => {
    const chatId = nextChatId();
    const stop = vi.fn();
    h.startTypingIndicator.mockReturnValueOnce(stop);
    h.downloadAndProcessTelegramFile.mockResolvedValue({
      filePath: "/tmp/workspace/voice_1_42.ogg",
      fileName: "voice_1_42.ogg",
      mimeType: "audio/ogg",
      size: 20,
      audio: Buffer.from("ogg"),
    });
    h.voiceConfig.mockResolvedValue({ url: "http://voice:8000", model: "m", language: null });
    h.transcribeRecording.mockResolvedValue({ ok: true, text: "hallo" });

    await processTelegramMessage(
      params(chatId, { messageText: "", fileInfo: { fileId: "v1", mimeType: "audio/ogg" } }),
    );

    expect(h.startTypingIndicator).toHaveBeenCalledWith(TOKEN, chatId);
    // The run gives the phone its own signal, so this one is gone by then.
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(
      h.runRoutedTelegramMessage.mock.invocationCallOrder[0]!,
    );
  });
});

// ─── Latest message wins ────────────────────────────────────────────────────

describe("processTelegramMessage  latest message wins", () => {
  it("drops a message superseded while queued behind the chat lock", async () => {
    const chatId = nextChatId();

    // The first run holds the lock until it settles; two more messages queue
    // behind it, and the middle one is superseded before its turn comes.
    let release!: () => void;
    h.runRoutedTelegramMessage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const firstRun = processTelegramMessage(params(chatId, { messageText: "first" }));
    await vi.waitFor(() => expect(h.runRoutedTelegramMessage).toHaveBeenCalledTimes(1));

    const secondRun = processTelegramMessage(params(chatId, { messageText: "second" }));
    const thirdRun = processTelegramMessage(params(chatId, { messageText: "third" }));

    release();
    await Promise.all([firstRun, secondRun, thirdRun]);

    const prompts = h.runRoutedTelegramMessage.mock.calls.map(
      (call) => (call[0] as { promptText: string }).promptText,
    );
    expect(prompts).toEqual(["first", "third"]);
  });
});
