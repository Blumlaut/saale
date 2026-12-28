import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { prisma } from "@/lib/db";
import { newId } from "@/lib/ids";
import { ownsMachine } from "@/lib/infra/queries";
import { machineNotFound } from "@/lib/infra/route";

/**
 * GET /api/infra/machines/[id]/notes. List notes for a machine
 */
export const GET = withSession<{ id: string }>(async ({ request, userId, params: { id } }) => {
  const searchParams = request.nextUrl.searchParams;
  const category = searchParams.get("category");

  const machine = await ownsMachine(id, userId);
  if (!machine) return machineNotFound();

  const where: Record<string, unknown> = { machineId: id };
  if (category) {
    where.category = category;
  }

  const notes = await prisma.infraNote.findMany({
    where,
    orderBy: { updatedAt: "desc" },
  });

  return NextResponse.json({
    notes: notes.map((n) => ({
      id: n.id,
      title: n.title,
      category: n.category,
      content: n.content,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
    })),
  });
});

/**
 * POST /api/infra/machines/[id]/notes. Create a note
 */
export const POST = withSession<{ id: string }>(async ({ request, userId, params: { id } }) => {
  const machine = await ownsMachine(id, userId);
  if (!machine) return machineNotFound();

  const body = await request.json();
  const { title, content, category } = body;

  if (!title || !content) {
    return NextResponse.json({ error: "Missing required fields: title, content" }, { status: 400 });
  }

  const note = await prisma.infraNote.create({
    data: {
      id: newId(),
      machineId: id,
      title,
      content,
      category: category ?? "general",
    },
  });

  return NextResponse.json({
    note: {
      id: note.id,
      title: note.title,
      category: note.category,
      content: note.content,
      createdAt: note.createdAt.toISOString(),
    },
  });
});
