import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { listUserMailboxes } from "@/lib/email/mailboxes";

/** GET /api/email/mailboxes. The folder pane: accounts, their folders, and every tag. */
export async function GET() {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  try {
    const mailboxes = await listUserMailboxes(authResult.user.id);
    return NextResponse.json(mailboxes);
  } catch (err) {
    console.error("[email-mailboxes] Failed to read the mailboxes:", err);
    return NextResponse.json({ error: "Failed to read the mailboxes" }, { status: 500 });
  }
}
