import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { MAX_VOICE_BYTES, voiceConfig } from "@/lib/voice/config";
import {
  TRANSCRIPTION_MESSAGES,
  transcribeRecording,
  type TranscriptionFailure,
} from "@/lib/voice/transcribe";

/** What a failure costs the browser, per reason. */
const STATUS: Record<TranscriptionFailure, number> = {
  "too-large": 413,
  unreachable: 502,
  server: 502,
  empty: 422,
};

/**
 * POST /api/voice/transcribe. A recording in, its text out.
 *
 * The browser sends the blob it recorded; this route forwards it to the
 * transcription server and returns only the text. Nothing is stored.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const config = await voiceConfig();
  if (!config) {
    return NextResponse.json({ error: "Voice input is off on this instance" }, { status: 404 });
  }

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_VOICE_BYTES) {
    return NextResponse.json({ error: TRANSCRIPTION_MESSAGES["too-large"] }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    console.error("Failed to read the recording's form data:", err);
    return NextResponse.json({ error: "The recording did not arrive" }, { status: 400 });
  }

  const audio = form.get("audio");
  if (!(audio instanceof File) || audio.size === 0) {
    return NextResponse.json({ error: "No recording was sent" }, { status: 400 });
  }

  const result = await transcribeRecording(audio, config);
  if (!result.ok) {
    return NextResponse.json(
      { error: TRANSCRIPTION_MESSAGES[result.failure] },
      { status: STATUS[result.failure] },
    );
  }

  return NextResponse.json({ text: result.text });
}
