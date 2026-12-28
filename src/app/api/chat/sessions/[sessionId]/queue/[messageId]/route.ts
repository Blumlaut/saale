import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import {
  isSessionActive,
  registerActiveSession,
  releaseSendQueue,
  setPendingPrompt,
} from "@/lib/redis";
import {
  claimQueuedMessage,
  getQueuedMessage,
  publishQueueUpdate,
  removeQueuedMessage,
  updateQueuedMessageContent,
} from "@/lib/chat/queue";
import { loadAttachmentImages } from "@/lib/chat/attachment-images";
import { requiredMessageText } from "@/lib/chat/message-content";
import { serializeChatMessage } from "@/lib/chat/serialize-message";
import { get, getPoolKey } from "@/lib/pi/agent-pool";
import { promptContentFor } from "@/lib/chat/third-party";
import { notifyMessagesChanged } from "@/lib/chat/message-events";
import { canRemoveMessage, isMessageSender } from "@/lib/chat/message-auth";
import { messageSenders } from "@/lib/chat/message-senders";

/**
 * /api/chat/sessions/:sessionId/queue/:messageId. act on one queued message.
 *
 * A queued message has not reached the agent yet, so these actions are plain
 * queue edits. they never touch the conversation. Delivery is the stream
 * route's job (see its `drainQueue`).
 *
 * - PATCH . rewrite the queued text before it is sent
 * - DELETE. cancel it (files included)
 * - POST  . send it now: steer it into the running agent, or hand it to the
 *            prompt path when the session is idle
 */

type QueueMessageParams = { sessionId: string; messageId: string };

export const PATCH = withChatSessionAccess<QueueMessageParams>(
  async ({ request, sessionId, params: { messageId }, userId, viewerId, isOwner, session }) => {
    const current = await getQueuedMessage(sessionId, messageId);
    if (!current) {
      return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
    }
    if (!isMessageSender(current, viewerId, isOwner)) {
      return NextResponse.json({ error: "You can only edit your own messages" }, { status: 403 });
    }

    let content: unknown;
    try {
      ({ content } = (await request.json()) as { content?: unknown });
    } catch (err) {
      console.error(`Failed to parse queue edit body for ${messageId}:`, err);
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const sanitizedContent = requiredMessageText(content);
    if (sanitizedContent === null) {
      return NextResponse.json({ error: "Content is required" }, { status: 400 });
    }

    const updated = await updateQueuedMessageContent(sessionId, messageId, sanitizedContent);
    if (!updated) {
      return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
    }

    await publishQueueUpdate(sessionId);
    const sender = session.projectId
      ? (
          await messageSenders([updated], {
            ownerId: userId,
            shared: true,
          })
        ).get(updated.id)
      : undefined;
    return NextResponse.json({
      ok: true,
      message: serializeChatMessage(updated, sender),
    });
  },
);

export const DELETE = withChatSessionAccess<QueueMessageParams>(
  async ({ sessionId, params: { messageId }, userId, viewerId, isOwner }) => {
    const current = await getQueuedMessage(sessionId, messageId);
    if (!current) {
      return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
    }
    if (!canRemoveMessage(current, viewerId, isOwner)) {
      return NextResponse.json({ error: "You can only cancel your own messages" }, { status: 403 });
    }
    const removed = await removeQueuedMessage(userId, sessionId, messageId);
    if (!removed) {
      return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
    }

    await publishQueueUpdate(sessionId);
    return NextResponse.json({ ok: true });
  },
);

export const POST = withChatSessionAccess<QueueMessageParams>(
  async ({ sessionId, params: { messageId }, userId, viewerId, isOwner }) => {
    const message = await getQueuedMessage(sessionId, messageId);
    if (!message) {
      return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
    }
    if (!canRemoveMessage(message, viewerId, isOwner)) {
      return NextResponse.json(
        { error: "You can only send your own queued messages" },
        { status: 403 },
      );
    }

    // An explicit "send now" is the user asking to keep going.
    await releaseSendQueue(sessionId);

    // Idle (nothing is generating): hand it to the prompt path exactly like a
    // fresh POST /messages. the client's SSE reconnect claims and prompts it.
    if (!(await isSessionActive(userId, sessionId))) {
      if (!(await claimQueuedMessage(sessionId, messageId))) {
        return NextResponse.json({ error: "Message is no longer queued" }, { status: 409 });
      }
      await registerActiveSession(userId, sessionId);
      await setPendingPrompt(sessionId, messageId);
      await publishQueueUpdate(sessionId);
      await notifyMessagesChanged(sessionId);
      return NextResponse.json({ ok: true, delivered: true, mode: "prompt" });
    }

    // A generation is running in this process: steer it into the agent, which
    // delivers the message as soon as the current turn finishes its tool calls
    //. no waiting for the whole run, and no wasted work.
    const pooled = get(getPoolKey(userId, sessionId));
    if (!pooled || !pooled.session.isStreaming) {
      return NextResponse.json(
        {
          ok: false,
          delivered: false,
          error: "Pi is busy elsewhere. the message stays queued and is sent next.",
        },
        { status: 409 },
      );
    }

    const images = await loadAttachmentImages(
      userId,
      message.attachments,
      `steered message ${messageId}`,
    );

    const content = promptContentFor(message, userId);
    try {
      await (images.length > 0
        ? pooled.session.steer(content, images)
        : pooled.session.steer(content));
    } catch (err) {
      console.error(`Failed to steer queued message ${messageId}:`, err);
      return NextResponse.json(
        {
          ok: false,
          delivered: false,
          error: err instanceof Error ? err.message : "Failed to send the message now",
        },
        { status: 500 },
      );
    }

    // The message is now part of the running turn: take it out of the queue so
    // the client shows it in the conversation instead of the strip.
    if (!(await claimQueuedMessage(sessionId, messageId))) {
      console.error(`Steered message ${messageId} was no longer queued`);
    }
    await publishQueueUpdate(sessionId);
    await notifyMessagesChanged(sessionId);
    return NextResponse.json({ ok: true, delivered: true, mode: "steered" });
  },
);
