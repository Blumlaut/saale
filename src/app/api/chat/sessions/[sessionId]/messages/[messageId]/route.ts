import { NextResponse } from "next/server";
import { withChatSessionAccess } from "@/lib/chat/route";
import { promptContentFor } from "@/lib/chat/third-party";
import { notifyMessagesChanged } from "@/lib/chat/message-events";
import { prisma } from "@/lib/db";
import {
  claimSendTurn,
  isSessionActive,
  registerActiveSession,
  releaseSendQueue,
  releaseSendTurn,
  setPendingHistoryRewind,
  setPendingPrompt,
} from "@/lib/redis";
import { get, getPoolKey } from "@/lib/pi/agent-pool";
import { requiredMessageText } from "@/lib/chat/message-content";
import { isMessageSender } from "@/lib/chat/message-auth";

/**
 * PATCH /api/chat/sessions/:sessionId/messages/:messageId. Edit a user message.
 *
 * Updates the message in place, deletes all messages after it,
 * and returns a stream URL for the new AI response.
 */
export const PATCH = withChatSessionAccess<{ sessionId: string; messageId: string }>(
  async ({ request, sessionId, params: { messageId }, userId, viewerId, isOwner }) => {
    // One edit or send owns the next turn; without the claim a send from
    // another tab can land while this rewrite is deciding what follows it.
    const sendClaimHeld = await claimSendTurn(sessionId);
    if (!sendClaimHeld) {
      return NextResponse.json(
        { error: "A response is already being generated. Please wait." },
        { status: 409 },
      );
    }

    try {
      // Check if a response is already being generated
      if (await isSessionActive(userId, sessionId)) {
        return NextResponse.json(
          { error: "A response is already being generated. Please wait." },
          { status: 409 },
        );
      }

      // Fetch the message
      const message = await prisma.chatMessage.findFirst({
        where: { id: messageId, sessionId },
      });

      if (!message) {
        return NextResponse.json({ error: "Message not found" }, { status: 404 });
      }
      if (!isMessageSender(message, viewerId, isOwner)) {
        return NextResponse.json({ error: "You can only edit your own messages" }, { status: 403 });
      }
      if (message.role !== "user") {
        return NextResponse.json({ error: "Only user messages can be edited" }, { status: 400 });
      }
      // Editing here rewrites history and deletes everything after the message.
      // A queued message has no history yet. it is edited (and deleted) through
      // /queue/:messageId instead.
      if (message.queuedAt) {
        return NextResponse.json(
          { error: "Message is queued. edit it from the send queue." },
          { status: 409 },
        );
      }

      const body = await request.json();
      const { content } = body;

      const sanitizedContent = requiredMessageText(content);
      if (sanitizedContent === null) {
        return NextResponse.json({ error: "Content is required" }, { status: 400 });
      }

      // Position of this message among the session's saved user messages. the
      // prompt path uses it to find the transcript entry the edit replaced.
      const savedUserMessages = await prisma.chatMessage.findMany({
        where: { sessionId, role: "user", queuedAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      const userMessageIndex = savedUserMessages.findIndex((m) => m.id === messageId);

      // Update the message in place and delete messages after it
      await prisma.$transaction(async (tx) => {
        // Update the message content
        await tx.chatMessage.update({
          where: { id: messageId, sessionId, session: { userId } },
          data: {
            content: sanitizedContent,
            editedAt: new Date(),
          },
        });

        // Delete all messages after this one, in the transcript's own order
        // (createdAt, id), so a newer row sharing this millisecond goes too.
        await tx.chatMessage.deleteMany({
          where: {
            sessionId,
            session: { userId },
            OR: [
              { createdAt: { gt: message.createdAt } },
              { createdAt: message.createdAt, id: { gt: messageId } },
            ],
          },
        });
      });

      // An edit asks for a new answer, so it resumes a stopped session the same
      // way sending does. Without this the stream decides "session stopped by the
      // user" and never prompts the edited message.
      await releaseSendQueue(sessionId);

      // Register in Redis so the 409 guard works before the SSE connection is made.
      await registerActiveSession(userId, sessionId);

      // Claim the prompt: the SSE connection for the edited message is the
      // expected prompter (see stream route).
      await setPendingPrompt(sessionId, messageId);

      // The agent transcript is append-only and still holds the messages this edit
      // deleted, so the connection that prompts must rewind it first. otherwise
      // the model reads the edited text as a new message after the old one.
      await setPendingHistoryRewind(sessionId, {
        messageId,
        previousContent: promptContentFor(message, userId),
        userMessageIndex,
      });

      // Clear lastPromptedMessageId so the stream re-prompts with the edited content.
      // The message ID is the same but its content has changed.
      const poolKey = getPoolKey(userId, sessionId);
      const pooled = get(poolKey);
      if (pooled) {
        pooled.lastPromptedMessageId = null;
      }

      await notifyMessagesChanged(sessionId);

      return NextResponse.json({
        ok: true,
        messageId,
        streamUrl: `/api/chat/sessions/${sessionId}/stream`,
      });
    } finally {
      await releaseSendTurn(sessionId);
    }
  },
);
