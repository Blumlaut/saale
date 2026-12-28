/**
 * The settings patch a write route carries.
 *
 * Both settings routes take one column-keyed object, and both answer the same
 * way when the body is not one, so the parse lives here.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-body";

/** The patch body, or the 400 to answer with. `what` names the body in the log line. */
export async function readSettingsPatch(
  request: NextRequest,
  what: string,
): Promise<{ ok: true; patch: Record<string, unknown> } | { ok: false; response: NextResponse }> {
  const read = await readJson(request, what);
  if (!read.ok) return read;

  const body = read.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Expected a settings object" }, { status: 400 }),
    };
  }

  return { ok: true, patch: body as Record<string, unknown> };
}
