import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { getContact, type ContactDto } from "@/lib/contacts/contacts";

/**
 * The signed-in user's contact for an `[id]` route, or the 401/404 it answers
 * with. The owner is part of the query, so another account's id reads as absent.
 */
export async function requireContactOwner(
  id: string,
): Promise<
  { ok: true; contact: ContactDto; userId: string } | { ok: false; response: NextResponse }
> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult;

  const contact = await getContact(authResult.user.id, id);
  if (!contact) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Contact not found" }, { status: 404 }),
    };
  }
  return { ok: true, contact, userId: authResult.user.id };
}
