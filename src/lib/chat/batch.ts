/**
 * Request plumbing shared by the chat batch routes (archive and delete): the
 * id list validation and the 400 wording each route answers with.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { z } from "zod";

/** Parse a batch route's JSON body; `wording` keeps each route's own 400 message. */
export async function parseChatBatchBody<T>(
  request: NextRequest,
  schema: z.ZodType<T>,
  wording: { log: string; invalidBody: string },
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch (err) {
    console.error(wording.log, err);
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    };
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json({ error: wording.invalidBody }, { status: 400 }),
    };
  }
  return { ok: true, data: parsed.data };
}
