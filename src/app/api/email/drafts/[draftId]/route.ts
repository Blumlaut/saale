import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession, sanitizeError } from "@/lib/auth";
import { deleteDraft, readDraft } from "@/lib/email/drafts";

/**
 * GET /api/email/drafts/:draftId. The draft, as the composer reopens it.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { draftId } = await params;
  try {
    const draft = await readDraft({ userId: authResult.user.id, draftId });
    if (!draft) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    return NextResponse.json({ draft });
  } catch (err) {
    console.error(`[email-drafts] Failed to read draft ${draftId}:`, err);
    return NextResponse.json({ error: sanitizeError(err) }, { status: 500 });
  }
}

/**
 * DELETE /api/email/drafts/:draftId. Throw the draft away on the server and here.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { draftId } = await params;
  try {
    const { deleted } = await deleteDraft({ userId: authResult.user.id, draftId });
    if (!deleted) return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    return NextResponse.json({ deleted: true });
  } catch (err) {
    console.error(`[email-drafts] Failed to delete draft ${draftId}:`, err);
    return NextResponse.json({ error: sanitizeError(err) }, { status: 500 });
  }
}
