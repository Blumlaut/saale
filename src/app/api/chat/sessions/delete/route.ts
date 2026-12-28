import { NextResponse } from "next/server";
import { z } from "zod";
import { queueChatDeletes } from "@/lib/chat/delete-runner";
import { parseChatBatchBody } from "@/lib/chat/batch";
import { withSession } from "@/lib/chat/route";
import { chatBatchIdsSchema, MAX_CHAT_BATCH } from "@/lib/chat/schema";

const bodySchema = z.object({
  ids: chatBatchIdsSchema,
  force: z.boolean().optional(),
});

/**
 * POST /api/chat/sessions/delete. Delete one chat or several.
 *
 * POST rather than DELETE because the ids travel in the request body, and one
 * route for both because a list that can delete a row and a list that can
 * delete a selection are the same request with a longer list.
 *
 * The removal runs in the background: this marks the chats, so the lists can
 * grey them, and answers with what is on its way out and what a checkout
 * refused. Every id is resolved per user inside `queueChatDeletes`, which
 * reports the ones that are not the user's (or nonexistent) as failures.
 */
export const POST = withSession(async ({ request, userId }) => {
  const body = await parseChatBatchBody(request, bodySchema, {
    log: "Chat delete: request body is not JSON:",
    invalidBody: `Expected an 'ids' array of 1-${MAX_CHAT_BATCH} chat ids`,
  });
  if (!body.ok) return body.response;

  const result = await queueChatDeletes(userId, body.data.ids, body.data.force === true);
  return NextResponse.json(result);
});
