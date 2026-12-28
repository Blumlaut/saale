/**
 * The HTTP answers the email sync routes give.
 *
 * A full refresh and an incremental sync report the same counts, so the
 * response mapping is shared.
 */

import { NextResponse } from "next/server";
import { sanitizeError } from "@/lib/auth";
import type { EmailSyncCounts } from "@/lib/email/sync";

/** Run a sync and answer with its counts, or the 500 a failed run reports. */
export async function emailSyncResponse(
  run: () => Promise<EmailSyncCounts>,
): Promise<NextResponse> {
  try {
    const result = await run();
    return NextResponse.json({
      synced: true,
      newMessages: result.newMessages,
      updatedMessages: result.updatedMessages,
      errors: result.errors,
    });
  } catch (err) {
    return NextResponse.json({ synced: false, error: sanitizeError(err) }, { status: 500 });
  }
}
