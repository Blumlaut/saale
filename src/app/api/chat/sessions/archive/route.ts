import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { unarchiveChats } from "@/lib/chat/archive";
import { queueChatArchives } from "@/lib/chat/archive-runner";

/** A batch this large is a client bug. refuse before the loop. */
const MAX_BATCH = 100;

const bodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(MAX_BATCH),
  archived: z.boolean(),
  force: z.boolean().optional(),
});

/**
 * POST /api/chat/sessions/archive. Archive or unarchive one chat or several.
 *
 * Archiving is queued: the request marks the chats, so the lists grey them at
 * once, and the runner tears down their checkouts. A chat holding work that
 * exists nowhere else is refused with `worktree-kept` before it is marked, and
 * the caller asks again with `force`. Every chat is resolved per user here, and
 * one the user does not own comes back as a failure.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch (err) {
    console.error("Chat archive: request body is not JSON:", err);
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: `Expected 'ids' (1-${MAX_BATCH}) and 'archived'` },
      { status: 400 },
    );
  }

  const { ids, archived, force } = parsed.data;
  if (archived) {
    const result = await queueChatArchives(authResult.user.id, ids, force === true);
    return NextResponse.json({ archived: result.queued, failed: result.failed });
  }

  return NextResponse.json(await unarchiveChats(authResult.user.id, ids));
}
