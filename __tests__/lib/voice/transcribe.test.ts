import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { MAX_VOICE_BYTES, type VoiceConfig } from "@/lib/voice/config";
import { transcribeRecording } from "@/lib/voice/transcribe";

const config: VoiceConfig = {
  url: "http://voice:8000",
  model: "Systran/faster-whisper-small",
  language: "de",
};

const mockFetch = vi.fn();
const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

/** One recording, as the browser or the bot hands it over. */
function recording(bytes = 1024): File {
  return new File([new Uint8Array(bytes)], "note.ogg", { type: "audio/ogg" });
}

/** A server answer carrying the given body. */
function answer(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
  consoleErrorSpy.mockClear();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("transcribeRecording", () => {
  it("returns the text the server decoded", async () => {
    mockFetch.mockResolvedValue(answer({ text: "  erinner mich an die rechnung  " }));

    const result = await transcribeRecording(recording(), config);

    expect(result).toEqual({ ok: true, text: "erinner mich an die rechnung" });
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://voice:8000/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect(form.get("model")).toBe("Systran/faster-whisper-small");
    expect(form.get("language")).toBe("de");
    expect((form.get("file") as File).name).toBe("note.ogg");
  });

  it("leaves the language out when the settings name none", async () => {
    mockFetch.mockResolvedValue(answer({ text: "hi" }));

    await transcribeRecording(recording(), { ...config, language: null });

    const form = (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as FormData;
    expect(form.has("language")).toBe(false);
  });

  it("installs the model the server lacks, then sends the recording again", async () => {
    mockFetch
      .mockResolvedValueOnce(answer({ error: "model not found" }, 404))
      .mockResolvedValueOnce(answer({}, 200))
      .mockResolvedValueOnce(answer({ text: "zweiter versuch" }));

    const result = await transcribeRecording(recording(), config);

    expect(result).toEqual({ ok: true, text: "zweiter versuch" });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect((mockFetch.mock.calls[1] as [string, RequestInit])[0]).toBe(
      "http://voice:8000/v1/models/Systran/faster-whisper-small",
    );
  });

  it("reports a server that does not answer", async () => {
    mockFetch.mockRejectedValue(new Error("connect ECONNREFUSED"));

    expect(await transcribeRecording(recording(), config)).toEqual({
      ok: false,
      failure: "unreachable",
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("http://voice:8000"),
      expect.any(Error),
    );
  });

  it("reports a refused transcription", async () => {
    mockFetch.mockResolvedValue(answer({ error: "boom" }, 500));

    expect(await transcribeRecording(recording(), config)).toEqual({
      ok: false,
      failure: "server",
    });
  });

  it("reports a recording the server heard nothing in", async () => {
    mockFetch.mockResolvedValue(answer({ text: "   " }));

    expect(await transcribeRecording(recording(), config)).toEqual({
      ok: false,
      failure: "empty",
    });
  });

  it("refuses a recording longer than one may be, before asking the server", async () => {
    const result = await transcribeRecording(recording(MAX_VOICE_BYTES + 1), config);

    expect(result).toEqual({ ok: false, failure: "too-large" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  describe("against a server that answers", () => {
    let server: Server;
    let url = "";
    let request: { contentType: string; body: string } | undefined;

    beforeAll(async () => {
      server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          request = {
            contentType: req.headers["content-type"] ?? "",
            body: Buffer.concat(chunks).toString("latin1"),
          };
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ text: " vom echten server " }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    });

    it("sends the recording as multipart and reads the text back", async () => {
      vi.unstubAllGlobals();

      const result = await transcribeRecording(recording(), { ...config, url });

      expect(result).toEqual({ ok: true, text: "vom echten server" });
      expect(request?.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(request?.body).toContain('name="file"; filename="note.ogg"');
      expect(request?.body).toContain('name="model"');
      expect(request?.body).toContain("Systran/faster-whisper-small");
    });

    it("reports a server that is not listening", async () => {
      vi.unstubAllGlobals();

      const result = await transcribeRecording(recording(), {
        ...config,
        url: "http://127.0.0.1:1",
      });

      expect(result).toEqual({ ok: false, failure: "unreachable" });
    });
  });
});
