import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireEmailMessageOwner } from "@/lib/auth";
import { saveMessageAttachments } from "@/lib/email/imap";

/** Longest list of names one request may ask for. */
const MAX_FILENAMES = 20;

/**
 * POST /api/email/messages/:messageId/attachments. Write the message's files
 * into the workspace.
 *
 * A message carries names and sizes until someone asks for the bytes, so this
 * is what a click on an attachment does. Body: `{ filenames?: string[] }`,
 * omitted for every file.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ messageId: string }> },
) {
  const { messageId } = await params;

  const authResult = await requireEmailMessageOwner(messageId);
  if (!authResult.ok) return authResult.response;

  const body = (await request.json().catch(() => ({}))) as { filenames?: unknown };
  const filenames = Array.isArray(body.filenames)
    ? body.filenames
        .filter((name): name is string => typeof name === "string")
        .slice(0, MAX_FILENAMES)
    : undefined;

  try {
    const saved = await saveMessageAttachments({
      userId: authResult.userId,
      messageId,
      ...(filenames && filenames.length > 0 ? { filenames } : {}),
    });

    if (!saved) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    return NextResponse.json({ attachments: saved.attachments });
  } catch (err) {
    console.error(`Failed to save attachments of message ${messageId}:`, err);
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}
