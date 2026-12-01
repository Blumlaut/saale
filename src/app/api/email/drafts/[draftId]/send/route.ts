import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession, sanitizeError } from "@/lib/auth";
import { DraftNotSendableError, sendDraft } from "@/lib/email/drafts";

/**
 * POST /api/email/drafts/:draftId/send. Send a saved draft and clear it from Drafts.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { draftId } = await params;
  try {
    const result = await sendDraft({ userId: authResult.user.id, draftId });
    if (!result) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DraftNotSendableError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error(`[email-drafts] Failed to send draft ${draftId}:`, err);
    return NextResponse.json({ error: sanitizeError(err) }, { status: 502 });
  }
}
