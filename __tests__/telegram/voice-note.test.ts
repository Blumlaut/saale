import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { NextRequest } from "next/server";
import { userIdentity } from "@/lib/sandbox/identity";

/**
 * A voice note from the webhook to the run, end to end.
 *
 * Everything a phone message touches is real here: the webhook route, the
 * update reader, the processor, the download into the workspace, and the
 * transcription request, which goes over HTTP to a server in this process. Only
 * Telegram's CDN, the database and the run itself are stood in for.
 */

const h = vi.hoisted(() => ({
  adminSettings: vi.fn(),
  getLinkByTelegramUserId: vi.fn(),
  setActiveTelegramSession: vi.fn(),
  resolveOrStartTelegramTarget: vi.fn(),
  runRoutedTelegramMessage: vi.fn(),
  expandPromptInChat: vi.fn(),
}));

const fakeBot = { api: { getFile: vi.fn(), sendMessage: vi.fn() } };

vi.mock("@/lib/db", () => ({
  prisma: { adminSettings: { findUnique: h.adminSettings } },
}));

// The webhook reads the instance's bot from here.
vi.mock("@/lib/telegram/bot", () => ({
  getTelegramBot: vi.fn(),
}));

// The real message builders stay; only the network client is a stand-in.
vi.mock("@/lib/telegram/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/telegram/client")>()),
  createBot: () => fakeBot,
  startTypingIndicator: () => () => {},
}));

vi.mock("@/lib/telegram/links", () => ({
  LINK_CODE_PATTERN: /^[A-Za-z0-9_-]{32}$/,
  getLinkByTelegramUserId: (...args: unknown[]) => h.getLinkByTelegramUserId(...args),
  setActiveTelegramSession: (...args: unknown[]) => h.setActiveTelegramSession(...args),
  consumeLinkCode: vi.fn(),
  updateLinkDisplayName: async () => {},
}));

vi.mock("@/lib/telegram/routing", () => ({
  resolveOrStartTelegramTarget: (...args: unknown[]) => h.resolveOrStartTelegramTarget(...args),
}));

vi.mock("@/lib/telegram/routed-run", () => ({
  runRoutedTelegramMessage: (...args: unknown[]) => h.runRoutedTelegramMessage(...args),
}));

vi.mock("@/lib/prompts/chat", () => ({
  expandPromptInChat: (...args: unknown[]) => h.expandPromptInChat(...args),
}));

vi.mock("@/lib/telegram/approval", () => ({
  handleApprovalCallback: async () => ({ handled: false }),
}));

vi.mock("@/lib/telegram/plugin-dialogs", () => ({
  handlePluginDialogCallback: async () => ({ handled: false }),
  takePluginDialogReply: async () => ({ consumed: false }),
}));

vi.mock("@/lib/telegram/command-prompts", () => ({
  handleCommandPromptCallback: async () => ({ handled: false }),
  handleTelegramCommand: vi.fn(),
}));

vi.mock("@/lib/telegram/group-events", () => ({ handleGroupServiceMessage: vi.fn() }));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const SECRET = "webhook-secret";
const SENDER_ID = 7256145893;
const CHAT_ID = 7256145893;
const MESSAGE_ID = 42;
const USER = "user-1";
const TEXT = "erinner mich an die rechnung";

const botConfig = {
  id: "global",
  encryptedToken: "enc",
  enabled: true,
  botId: BigInt(1),
  botUsername: "saale_bot",
  webhookSecret: SECRET,
  updatedByUserId: "admin-1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

const ogg = Buffer.from("OggS-opus-bytes");

let volume: string;
let transcriptionServer: Server;
let voiceUrl = "";
let transcriberRequest: { contentType: string; body: string } | undefined;
let post: (request: NextRequest) => Promise<Response>;

const workspaceOf = (userId: string) => path.join(volume, userIdentity(userId));

/** The update Telegram sends for a voice message. */
function voiceUpdate() {
  return {
    update_id: 1,
    message: {
      message_id: MESSAGE_ID,
      chat: { id: CHAT_ID, type: "private" },
      from: { id: SENDER_ID, first_name: "Jane" },
      voice: { file_id: "voice-file-1", mime_type: "audio/ogg", file_size: ogg.length },
    },
  };
}

function webhookRequest(update: unknown) {
  return new NextRequest("http://localhost/api/integrations/telegram/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": SECRET,
    },
    body: JSON.stringify(update),
  });
}

beforeAll(async () => {
  volume = await fs.mkdtemp(path.join(os.tmpdir(), "saale-tg-voice-"));
  vi.stubEnv("SANDBOX_WORKSPACES_DIR", volume);
  vi.stubEnv("SANDBOX_USER", "root");
  vi.stubEnv("VOICE_ENABLED", "1");

  transcriptionServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      transcriberRequest = {
        contentType: req.headers["content-type"] ?? "",
        body: Buffer.concat(chunks).toString("latin1"),
      };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ text: TEXT }));
    });
  });
  await new Promise<void>((resolve) => transcriptionServer.listen(0, "127.0.0.1", resolve));
  const address = transcriptionServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  voiceUrl = `http://127.0.0.1:${port}`;

  // Telegram's CDN answers with the recording; everything else is real.
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.telegram.org/file/")) {
      return new Response(new Uint8Array(ogg), { status: 200 });
    }
    return realFetch(input, init);
  });

  vi.resetModules();
  const { getTelegramBot } = await import("@/lib/telegram/bot");
  vi.mocked(getTelegramBot).mockResolvedValue(botConfig as never);
  ({ POST: post } = await import("@/app/api/integrations/telegram/webhook/route"));
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    transcriptionServer.close((err) => (err ? reject(err) : resolve())),
  );
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fs.rm(volume, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VOICE_URL", voiceUrl);
  transcriberRequest = undefined;
  h.adminSettings.mockResolvedValue({
    voiceEnabled: true,
    voiceModel: null,
    voiceLanguage: null,
  });
  h.getLinkByTelegramUserId.mockResolvedValue({
    id: "link-1",
    userId: USER,
    telegramUserId: BigInt(SENDER_ID),
    telegramChatId: BigInt(CHAT_ID),
    displayName: "Jane",
  });
  h.setActiveTelegramSession.mockResolvedValue(undefined);
  h.resolveOrStartTelegramTarget.mockResolvedValue({ sessionId: "sess-1", via: "active" });
  h.runRoutedTelegramMessage.mockResolvedValue(undefined);
  h.expandPromptInChat.mockImplementation(async ({ text }: { text: string }) => text);
  fakeBot.api.getFile.mockResolvedValue({ file_path: "voice/file_1.oga", file_id: "voice-file-1" });
  fakeBot.api.sendMessage.mockResolvedValue({ message_id: 1 });
});

describe("a Telegram voice note", () => {
  it("reaches the run as the words it carried, with the recording in the workspace", async () => {
    const fileName = `voice_${CHAT_ID}_${MESSAGE_ID}.ogg`;
    const filePath = path.join(workspaceOf(USER), "telegram_files", fileName);

    expect((await post(webhookRequest(voiceUpdate()))).status).toBe(200);

    // The run is dispatched from the webhook's handler.
    await vi.waitFor(() => expect(h.runRoutedTelegramMessage).toHaveBeenCalled());
    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as {
      userId: string;
      sessionId: string;
      promptText: string;
      content: string;
      document?: { filePath: string; mimeType: string; fileName: string };
    };

    expect(call.userId).toBe(USER);
    expect(call.sessionId).toBe("sess-1");
    expect(call.promptText).toBe(
      `${TEXT}\n[Voice message attached: ${fileName} (audio/ogg) at ${filePath}]`,
    );
    expect(call.content).toBe(call.promptText);
    expect(call.document).toMatchObject({ filePath, mimeType: "audio/ogg", fileName });

    // The recording that was transcribed is the one the prompt points at.
    expect((await fs.readFile(filePath)).equals(ogg)).toBe(true);
    expect(transcriberRequest?.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(transcriberRequest?.body).toContain(`filename="${fileName}"`);
    expect(transcriberRequest?.body).toContain(ogg.toString("latin1"));

    // The phone gets no refusal: the sender is linked and the message ran.
    expect(fakeBot.api.sendMessage).not.toHaveBeenCalled();
  });

  it("still hands the file over when the transcription server is off", async () => {
    vi.stubEnv("VOICE_URL", "");

    expect((await post(webhookRequest(voiceUpdate()))).status).toBe(200);

    await vi.waitFor(() => expect(h.runRoutedTelegramMessage).toHaveBeenCalled());
    const call = h.runRoutedTelegramMessage.mock.calls[0]![0] as { promptText: string };

    expect(call.promptText).toMatch(/^\[Voice message attached: voice_\d+_42\.ogg/);
    expect(call.promptText).not.toContain(TEXT);
    expect(transcriberRequest).toBeUndefined();
  });
});
