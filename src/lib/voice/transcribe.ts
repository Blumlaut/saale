/**
 * One recording, turned into text by the instance's transcription server.
 *
 * The browser's mic button and a Telegram voice note arrive from two places, so
 * the request and its failure cases live here and both callers read them the
 * same way.
 */

import {
  MAX_VOICE_BYTES,
  VOICE_DOWNLOAD_TIMEOUT_MS,
  VOICE_TIMEOUT_MS,
  type VoiceConfig,
} from "./config";

/** Why a recording came back without words. */
export type TranscriptionFailure = "too-large" | "unreachable" | "server" | "empty";

export type TranscriptionResult =
  { ok: true; text: string } | { ok: false; failure: TranscriptionFailure };

/** What a person is told when a recording cannot be transcribed. */
export const TRANSCRIPTION_MESSAGES: Record<TranscriptionFailure, string> = {
  "too-large": "That recording is too long",
  unreachable: "The transcription server did not answer",
  server: "Speech could not be transcribed",
  empty: "Nothing was picked up. try speaking closer",
};

/** Send the recording on, as the OpenAI transcription endpoint wants it. */
function requestTranscription(audio: File, config: VoiceConfig): Promise<Response> {
  const form = new FormData();
  form.append("file", audio, audio.name || "recording.webm");
  form.append("model", config.model);
  form.append("response_format", "json");
  if (config.language) form.append("language", config.language);

  return fetch(`${config.url}/v1/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
  });
}

/**
 * Ask the server for the model it said it lacks.
 *
 * A fresh server has none, and the transcription endpoint does not fetch one on
 * its own, so the first recording installs it. That download is the slow part of
 * a deployment's first day, not of a recording.
 */
async function installModel(config: VoiceConfig): Promise<void> {
  try {
    const response = await fetch(`${config.url}/v1/models/${config.model}`, {
      method: "POST",
      signal: AbortSignal.timeout(VOICE_DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error(
        `The transcription server refused to install ${config.model}:`,
        response.status,
        detail.slice(0, 500),
      );
    }
  } catch (err) {
    console.error(`Failed to ask the transcription server for ${config.model}:`, err);
  }
}

/** Transcribe one recording, installing the model if the server has none yet. */
export async function transcribeRecording(
  audio: File,
  config: VoiceConfig,
): Promise<TranscriptionResult> {
  if (audio.size > MAX_VOICE_BYTES) return { ok: false, failure: "too-large" };

  let upstream: Response;
  try {
    upstream = await requestTranscription(audio, config);
    if (upstream.status === 404) {
      await installModel(config);
      upstream = await requestTranscription(audio, config);
    }
  } catch (err) {
    console.error(`Failed to reach the transcription server at ${config.url}:`, err);
    return { ok: false, failure: "unreachable" };
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    console.error(`Transcription server answered ${upstream.status}:`, detail.slice(0, 500));
    return { ok: false, failure: "server" };
  }

  const data = (await upstream.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof data?.text === "string" ? data.text.trim() : "";
  if (!text) return { ok: false, failure: "empty" };

  return { ok: true, text };
}
