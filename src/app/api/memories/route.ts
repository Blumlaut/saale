import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { parsePageWindow } from "@/lib/api-query";
import { prisma } from "@/lib/db";
import { createMemory, serializeMemory } from "@/lib/memory/store";
import { countMemories, searchMemories } from "@/lib/search/sources";

/**
 * GET /api/memories. List user's memories with optional filters
 * Query params: collection, tag, search, limit, offset
 */
export const GET = withSession(async ({ request, userId }) => {
  const { searchParams } = new URL(request.url);
  const collection = searchParams.get("collection") ?? undefined;
  const tag = searchParams.get("tag") ?? undefined;
  const search = searchParams.get("search") ?? undefined;
  const { limit, offset } = parsePageWindow(searchParams);

  const where: Record<string, unknown> = { userId };
  if (collection) where.collection = collection;
  if (tag) where.tags = { has: tag };

  const trimmedSearch = search?.trim();

  if (trimmedSearch) {
    const filters = { collection, tags: tag ? [tag] : undefined };
    const [memories, total] = await Promise.all([
      searchMemories(userId, trimmedSearch, { ...filters, limit, offset }),
      countMemories(userId, trimmedSearch, filters),
    ]);

    return NextResponse.json({
      memories: memories.map(serializeMemory),
      total,
      limit,
      offset,
    });
  }

  const [memories, total] = await Promise.all([
    prisma.memory.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.memory.count({ where }),
  ]);

  return NextResponse.json({
    memories: memories.map(serializeMemory),
    total,
    limit,
    offset,
  });
});

/**
 * POST /api/memories. Create a new memory
 */
export const POST = withSession(async ({ request, userId }) => {
  const body = await request.json();
  const { collection, title, content, tags } = body;

  if (!collection || !title || !content) {
    return NextResponse.json(
      { error: "Missing required fields: collection, title, content" },
      { status: 400 },
    );
  }

  const memory = await createMemory(userId, {
    collection,
    title,
    content,
    tags,
  });

  return NextResponse.json({ memory: serializeMemory(memory) });
});
