import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  updateContact,
  deleteContact,
  contactUpdateSchema,
  parseContactInput,
} from "@/lib/contacts/contacts";
import { requireContactOwner } from "@/lib/contacts/route";

/**
 * GET /api/contacts/[id]. Get a single contact
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = await requireContactOwner(id);
  if (!owned.ok) return owned.response;

  return NextResponse.json({ contact: owned.contact });
}

/**
 * PATCH /api/contacts/[id]. Update a contact
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owned = await requireContactOwner(id);
  if (!owned.ok) return owned.response;

  const parsed = parseContactInput(contactUpdateSchema, await request.json());
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const contact = await updateContact(owned.userId, id, parsed.data);
    return NextResponse.json({ contact });
  } catch (err) {
    if (err instanceof Error && err.message === "Contact not found") {
      return NextResponse.json({ error: "Contact not found" }, { status: 404 });
    }
    console.error("Failed to update contact:", err);
    return NextResponse.json({ error: "Failed to update contact" }, { status: 500 });
  }
}

/**
 * DELETE /api/contacts/[id]. Delete a contact
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const owned = await requireContactOwner(id);
  if (!owned.ok) return owned.response;

  const deleted = await deleteContact(owned.userId, id);
  if (!deleted) {
    return NextResponse.json({ error: "Contact not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
