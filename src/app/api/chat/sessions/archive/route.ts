import { NextResponse } from "next/server";
import { z } from "zod";
import { unarchiveChats } from "@/lib/chat/archive";
import { queueChatArchives } from "@/lib/chat/archive-runner";
import { parseChatBatchBody } from "@/lib/chat/batch";
import { withSession } from "@/lib/chat/route";
import { chatBatchIdsSchema, MAX_CHAT_BATCH } from "@/lib/chat/schema";

const bodySchema = z.object({
  ids: chatBatchIdsSchema,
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
export const POST = withSession(async ({ request, userId }) => {
  const body = await parseChatBatchBody(request, bodySchema, {
    log: "Chat archive: request body is not JSON:",
    invalidBody: `Expected 'ids' (1-${MAX_CHAT_BATCH}) and 'archived'`,
  });
  if (!body.ok) return body.response;

  const { ids, archived, force } = body.data;
  if (archived) {
    const result = await queueChatArchives(userId, ids, force === true);
    return NextResponse.json({ archived: result.queued, failed: result.failed });
  }

  return NextResponse.json(await unarchiveChats(userId, ids));
});
