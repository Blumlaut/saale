/**
 * The HTTP answers the prompt routes give.
 *
 * An admin's shared prompts and an account's own prompts differ only in the
 * owner they write to, so the input check and the response mapping are shared.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  normalizePromptInput,
  serializePrompt,
  type PromptInput,
  type PromptWrite,
} from "@/lib/prompts/store";

/** Validate a create or update body, or give the 400 to answer with. */
export async function readPromptInput(
  request: NextRequest,
): Promise<{ ok: true; value: PromptInput } | { ok: false; response: NextResponse }> {
  const input = normalizePromptInput(await request.json());
  if (!input.ok) {
    return { ok: false, response: NextResponse.json({ error: input.error }, { status: 400 }) };
  }
  return { ok: true, value: input.value };
}

/** Answer a prompt write: the serialized prompt, or the 404/409/400 it failed with. */
export function promptWriteResponse(result: PromptWrite | null): NextResponse {
  if (!result) return NextResponse.json({ error: "Prompt not found" }, { status: 404 });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.conflict ? 409 : 400 });
  }
  return NextResponse.json({ prompt: serializePrompt(result.prompt) });
}
