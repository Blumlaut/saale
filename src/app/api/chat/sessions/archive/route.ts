import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { setChatsArchived } from "@/lib/chat/archive";

/** A batch this large is a client bug, not a workflow. refuse before the loop. */
const MAX_BATCH = 100;

const bodySchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(MAX_BATCH),
  archived: z.boolean(),
  force: z.boolean().optional(),
});

/**
 * POST /api/chat/sessions/archive. Archive or unarchive one chat or several.
 *
 * Archiving a project chat removes its checkout, so a chat holding work that
 * exists nowhere else is refused with `worktree-kept` and the caller asks again
 * with `force`. Every chat is resolved per user here, and one that is not the
 * user's comes back as a failure rather than a silent no-op.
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

  const result = await setChatsArchived(
    authResult.user.id,
    parsed.data.ids,
    parsed.data.archived,
    parsed.data.force === true,
  );
  return NextResponse.json(result);
}
