import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession, sanitizeError } from "@/lib/auth";
import { DraftAccountNotFoundError, DraftNotFoundError, saveDraft } from "@/lib/email/drafts";

/** RFC 5322 allows 998 characters in a header value; a subject longer than that is not mail. */
const MAX_SUBJECT_LENGTH = 998;

const saveDraftSchema = z.object({
  id: z.string().trim().min(1).nullish(),
  accountId: z.string().trim().min(1),
  to: z.array(z.string().trim().min(1)),
  cc: z.array(z.string().trim().min(1)).optional(),
  bcc: z.array(z.string().trim().min(1)).optional(),
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string(),
  inReplyTo: z.string().trim().min(1).nullish(),
});

/**
 * POST /api/email/drafts. Save a draft into the account's Drafts folder.
 *
 * The answer carries the draft's id, so the next save replaces this copy rather
 * than adding a second one.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const parsed = saveDraftSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(", ") },
      { status: 400 },
    );
  }

  try {
    const draft = await saveDraft({
      userId: authResult.user.id,
      input: {
        accountId: parsed.data.accountId,
        to: parsed.data.to,
        cc: parsed.data.cc ?? [],
        bcc: parsed.data.bcc ?? [],
        subject: parsed.data.subject,
        body: parsed.data.body,
        id: parsed.data.id ?? null,
        inReplyTo: parsed.data.inReplyTo ?? null,
      },
    });
    return NextResponse.json({ draft });
  } catch (err) {
    if (err instanceof DraftAccountNotFoundError) {
      return NextResponse.json({ error: "Email account not found" }, { status: 404 });
    }
    if (err instanceof DraftNotFoundError) {
      return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    }
    console.error(`[email-drafts] Failed to save a draft for user ${authResult.user.id}:`, err);
    return NextResponse.json({ error: sanitizeError(err) }, { status: 500 });
  }
}
