import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireMemoryOwner } from "@/lib/auth";
import { deleteMemory, serializeMemory, updateMemory } from "@/lib/memory/store";

/**
 * GET /api/memories/[id]. Get a single memory
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const owned = await requireMemoryOwner(id);
  if (!owned.ok) return owned.response;

  return NextResponse.json({ memory: serializeMemory(owned.memory) });
}

/**
 * PATCH /api/memories/[id]. Update a memory
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const owned = await requireMemoryOwner(id);
  if (!owned.ok) return owned.response;

  const memory = await updateMemory(owned.userId, id, await request.json());
  if (!memory) {
    return NextResponse.json({ error: "Memory not found" }, { status: 404 });
  }

  return NextResponse.json({ memory: serializeMemory(memory) });
}

/**
 * DELETE /api/memories/[id]. Delete a memory
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const owned = await requireMemoryOwner(id);
  if (!owned.ok) return owned.response;

  const deleted = await deleteMemory(owned.userId, id);
  if (!deleted) {
    return NextResponse.json({ error: "Memory not found" }, { status: 404 });
  }

  return NextResponse.json({ success: true });
}
