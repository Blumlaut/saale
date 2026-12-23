import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { readJsonBody } from "@/lib/api-body";
import { requireChatSessionOwner } from "@/lib/auth";
import { chatHref } from "@/lib/chat/chat-href";
import { prisma } from "@/lib/db";
import {
  claimSendTurn,
  isAgentBuilding,
  isSendQueueHeld,
  isSessionActive,
  isSessionBusy,
  registerActiveSession,
  releaseSendQueue,
  releaseSendTurn,
  setPendingPrompt,
} from "@/lib/redis";
import { deleteAllImages } from "@/lib/image-attachment";
import { refuseArchivedRun } from "@/lib/chat/archive";
import { renderedImagesToDelete } from "@/lib/chat/rendered-images";
import { renderedImagePaths } from "@/lib/chat/tool-meta";
import {
  interruptPendingApprovals,
  type ApprovalInterruptMode,
} from "@/lib/chat/approval-interrupt";
import {
  countQueuedMessages,
  listQueuedMessages,
  MAX_QUEUED_MESSAGES,
  publishQueueUpdate,
  serializeQueuedMessages,
} from "@/lib/chat/queue";
import { promptTitleFields } from "@/lib/chat/derive-title";
import { sendMessageSchema } from "@/lib/chat/schema";
import { expandPromptInChat } from "@/lib/prompts/chat";
import {
  serializeChatMessage,
  type ChatMessageWithAttachments,
} from "@/lib/chat/serialize-message";
import {
  adoptChatUpload,
  buildAttachmentPromptText,
  validateChatAttachment,
  type AdoptedChatFile,
  type StoredChatFile,
} from "@/lib/file-attachment";
import { FileNotFoundError, FileUploadError } from "@/lib/files/errors";
import { chatModelPurpose, resolveModelForPurpose } from "@/lib/pi/model-resolution";
import { loadProjectChatDefaults } from "@/lib/coder/project-tools";
import { newId } from "@/lib/ids";

/**
 * Messages one page of the transcript carries.
 *
 * A long chat's whole history is megabytes of text and tool output, and a
 * transcript is read from its tail, so the conversation arrives in pages and
 * the reader fetches older ones with `?before=`.
 */
const MESSAGES_PAGE_SIZE = 60;

/** Ceiling for `?limit=`, so one request cannot ask for the whole chat again. */
const MESSAGES_MAX_PAGE_SIZE = 200;

function pageSizeParam(raw: string | null): number {
  const asked = Number(raw);
  if (!Number.isInteger(asked) || asked <= 0) return MESSAGES_PAGE_SIZE;
  return Math.min(asked, MESSAGES_MAX_PAGE_SIZE);
}

/**
 * A page of the conversation, newest first internally and returned in
 * transcript order.
 *
 * The `id` tiebreak keeps a page boundary stable when several rows share a
 * millisecond, which a compaction and the turn after it do.
 */
async function loadTranscriptPage(
  sessionId: string,
  limit: number,
  before: string | null,
): Promise<{ messages: ChatMessageWithAttachments[]; hasEarlier: boolean } | null> {
  let cursor: { id: string; createdAt: Date } | null = null;
  if (before) {
    cursor = await prisma.chatMessage.findFirst({
      where: { id: before, sessionId, queuedAt: null },
      select: { id: true, createdAt: true },
    });
    if (!cursor) return null;
  }

  const rows = await prisma.chatMessage.findMany({
    where: {
      sessionId,
      queuedAt: null,
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: TRANSCRIPT_ORDER,
    take: limit + 1,
    include: { attachments: true },
  });

  const hasEarlier = rows.length > limit;
  return { messages: (hasEarlier ? rows.slice(0, limit) : rows).reverse(), hasEarlier };
}

const TRANSCRIPT_ORDER: Prisma.ChatMessageOrderByWithRelationInput[] = [
  { createdAt: "desc" },
  { id: "desc" },
];

/**
 * GET /api/chat/sessions/:sessionId/messages. The newest page of the
 * conversation, or the page before `?before=<messageId>`.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;
  const chatSession = authResult.session;

  const { searchParams } = new URL(request.url);

  // Queued messages are not part of the conversation yet. they are rendered
  // in the composer's queue strip until the server delivers them.
  const [page, queuedMessages] = await Promise.all([
    loadTranscriptPage(
      sessionId,
      pageSizeParam(searchParams.get("limit")),
      searchParams.get("before"),
    ),
    listQueuedMessages(sessionId),
  ]);

  if (!page) {
    return NextResponse.json({ error: "Unknown message cursor" }, { status: 400 });
  }
  const { messages, hasEarlier } = page;

  // Source of truth: Redis tracks active generations (ephemeral. cleared on crash).
  // processingSince is a DB timestamp that survives crashes and must not be trusted.
  const [isGenerating, isBuilding, queueHeld] = await Promise.all([
    isSessionActive(authResult.userId, sessionId),
    // The first message of a coder chat builds the workspace before any of it
    // streams. A client that comes back to the chat mid-build has to know a
    // reply is still owed, or it reads as idle and never asks for the build.
    isAgentBuilding(sessionId),
    isSendQueueHeld(sessionId),
  ]);

  const fallbackModel =
    chatSession.modelProvider && chatSession.modelName
      ? null
      : ((await resolveModelForPurpose(authResult.userId, chatModelPurpose(chatSession))) ?? null);

  // The active tool (if any) is persisted by the session event tracker at
  // tool_execution_start and cleared at tool_execution_end. It lets a client
  // that connects/refreshes mid-tool. when the SSE buffer replay is
  // unavailable (expired/trimmed). show what Pi is running instead of a
  // bare "Thinking…".
  const activeTool =
    isGenerating && chatSession.activeToolCallId
      ? {
          toolCallId: chatSession.activeToolCallId,
          name: chatSession.activeToolName,
          args: chatSession.activeToolArgs as Record<string, unknown> | null,
          startedAt: chatSession.activeToolStartedAt?.toISOString() ?? null,
        }
      : null;

  // A subagent is a chat of its own, and the header says which chat asked for
  // it. Read here, so opening a child from its own page needs no second request.
  const parent = chatSession.parentSessionId
    ? await prisma.chatSession.findFirst({
        where: { id: chatSession.parentSessionId, userId: authResult.userId },
        select: { id: true, title: true, projectId: true },
      })
    : null;

  return NextResponse.json({
    session: {
      id: chatSession.id,
      // A chat is named by its first message, so the list beside the
      // conversation learns the title from this reload instead of a request of
      // its own.
      title: chatSession.title,
      temporary: chatSession.temporary,
      // A project chat in the archive has no checkout left: the view reads the
      // transcript and leaves the composer off.
      archived: chatSession.archivedAt !== null,
      archivedReadOnly: chatSession.archivedAt !== null && chatSession.projectId !== null,
      modelProvider: chatSession.modelProvider,
      modelName: chatSession.modelName,
      // What answers while the chat has picked no model. the header names it
      // instead of showing an empty picker. Null when nothing resolves.
      defaultModel: fallbackModel,
      thinkingLevel: chatSession.thinkingLevel,
      toolConfig: chatSession.toolConfig,
      // A coder chat lays these under its own, so the sheet shows the switches
      // the session actually runs with.
      projectToolConfig: chatSession.projectId
        ? (await loadProjectChatDefaults(authResult.userId, chatSession.projectId)).toolConfig
        : null,
      isGenerating,
      isBuilding,
      queueHeld,
      activeTool,
      subagentOf: parent
        ? {
            id: parent.id,
            title: parent.title,
            href: chatHref(parent.projectId, parent.id),
            role: chatSession.agentRole,
          }
        : null,
    },
    messages: messages.map(serializeChatMessage),
    queuedMessages: serializeQueuedMessages(queuedMessages),
    hasEarlier,
  });
}

/**
 * POST /api/chat/sessions/:sessionId/messages. Add a message (triggers streaming via SSE)
 *
 * Takes JSON: { content: string, attachments?: ChatAttachmentRef[] }. An
 * attachment names a chunked upload the composer already staged in the
 * workspace (see `/api/files/upload`), so a large file reaches the agent
 * without ever passing through this route's memory.
 *
 * When the session is busy. a generation running, or a manual compaction
 * holding it. the message is queued instead of rejected: the row is saved with
 * `queuedAt` set and the server delivers it when the session is free again (see
 * the chat stream route's drain). One exception: when tool approvals are
 * pending, the message counts as a denial of all of them and is steered into
 * the running turn immediately (`interruptPendingApprovals`).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;
  const chatSession = authResult.session;

  // An archived project chat lost its checkout, so a message here could never be
  // answered. Says so before anything is written to the transcript.
  try {
    await refuseArchivedRun(authResult.userId, sessionId);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "This chat is archived" },
      { status: 409 },
    );
  }

  let runBusy = await isSessionBusy(authResult.userId, sessionId);
  let queued = runBusy;
  // One send owns the next turn. A second send while the first is still
  // building its message queues behind it instead of overwriting its claim.
  let sendClaimHeld = false;
  if (!queued) {
    sendClaimHeld = await claimSendTurn(sessionId);
    if (!sendClaimHeld) queued = true;
  }

  // Sending something means "keep going": a stopped session's queue (and this
  // message) resumes.
  await releaseSendQueue(sessionId);

  if (queued && (await countQueuedMessages(sessionId)) >= MAX_QUEUED_MESSAGES) {
    if (sendClaimHeld) await releaseSendTurn(sessionId);
    return NextResponse.json(
      { error: `Send queue is full (${MAX_QUEUED_MESSAGES} messages). Wait for a response first.` },
      { status: 429 },
    );
  }

  try {
    const body = await readJsonBody(request, sendMessageSchema);
    if (!body.ok) return body.response;

    const content = body.data.content ?? "";
    const attachments: Array<{
      stored: StoredChatFile;
      fileName: string;
      mimeType: string;
      size: number;
      /** Absolute path in the agent workspace, or null when not delivered. */
      agentPath: string | null;
    }> = [];

    // Adopt every staged upload before the message exists: a file the agent
    // cannot reach is worse than a send that failed and can be retried.
    for (const ref of body.data.attachments ?? []) {
      const error = validateChatAttachment(ref);
      if (error) return NextResponse.json({ error }, { status: 400 });

      let adopted: AdoptedChatFile;
      try {
        adopted = await adoptChatUpload(authResult.userId, ref);
      } catch (err) {
        // A staged upload that is gone or short is the composer's mistake to
        // fix by sending the file again, not a server fault.
        if (err instanceof FileNotFoundError || err instanceof FileUploadError) {
          return NextResponse.json({ error: `${ref.fileName}: ${err.message}` }, { status: 400 });
        }
        throw err;
      }

      attachments.push({
        stored: adopted.stored,
        fileName: ref.fileName,
        mimeType: ref.mimeType,
        size: ref.size,
        agentPath: adopted.agentPath,
      });
    }

    if (!content.trim() && attachments.length === 0) {
      return NextResponse.json({ error: "Content is required" }, { status: 400 });
    }

    // Strip null bytes and limit length
    const sanitizedContent = content.replace(/\0/g, "").slice(0, 100_000);

    // A prompt expands before the row is written, so the stored text is the
    // text the model gets and an edit still finds it in the transcript.
    const messageContent = await expandPromptInChat({
      userId: authResult.userId,
      sessionId,
      text: sanitizedContent,
    });

    // A run may have started while the message was being built (a recovered
    // run, a drain in another tab). Queue behind it instead of prompting over it.
    if (sendClaimHeld && (await isSessionBusy(authResult.userId, sessionId))) {
      await releaseSendTurn(sessionId);
      sendClaimHeld = false;
      runBusy = true;
      queued = true;
    }

    // Append file-reference lines so the model knows where uploaded files
    // live (same convention as Telegram documents).
    const promptContent =
      attachments.length > 0
        ? `${messageContent ? `${messageContent}\n` : ""}${buildAttachmentPromptText(
            attachments.map((att) => ({
              fileName: att.fileName,
              mimeType: att.mimeType,
              agentPath: att.agentPath,
            })),
          )}`
        : messageContent;

    // A message that arrives while tool approvals are waiting is the user's
    // answer to them: deny the pending request(s) and hand the message to the
    // running agent immediately, so the model acts on what the user wants.
    // "steered" messages join the live turn and are not part of the queue.
    let interruptMode: ApprovalInterruptMode | null = null;
    if (runBusy) {
      interruptMode = await interruptPendingApprovals({
        userId: authResult.userId,
        sessionId,
        content: promptContent,
        attachments: attachments.map((att) => ({
          storagePath: att.stored.storagePath,
          mimeType: att.mimeType,
        })),
      });
    }

    // Save user message with attachments in a single transaction. Queued
    // messages are stamped with `queuedAt` so they stay out of the
    // conversation until the server delivers them.
    const userMessage = await prisma.chatMessage.create({
      data: {
        id: newId(),
        sessionId,
        role: "user",
        content: promptContent,
        queuedAt: queued && interruptMode !== "steered" ? new Date() : null,
        ...(attachments.length > 0 && {
          attachments: {
            create: attachments.map((att) => ({
              id: newId(),
              storageId: att.stored.storageId,
              fileName: att.fileName,
              mimeType: att.mimeType,
              size: att.size,
              width: att.stored.width ?? null,
              height: att.stored.height ?? null,
              storagePath: att.stored.storagePath,
            })),
          },
        }),
      },
    });

    // Fetch the created message with attachments
    const userMessageWithAttachments = await prisma.chatMessage.findUnique({
      where: { id: userMessage.id },
      include: { attachments: true },
    });

    // Update session metadata. sending a message is real chat activity, so
    // also advance lastActivityAt (the UI's sort/display timestamp). The chat is
    // named here, in the request that carried the prompt.
    const titleText = messageContent || attachments[0]?.fileName || "Attachment";
    const updatedSession = await prisma.chatSession.update({
      where: { id: sessionId, userId: authResult.userId },
      data: {
        messageCount: { increment: 1 },
        lastActivityAt: new Date(),
        ...promptTitleFields(chatSession.titleSource, titleText),
      },
      select: { title: true },
    });

    // A queued message is delivered by the stream route's drain once the
    // session is free again. it must not claim the prompt itself.
    if (queued && interruptMode !== "steered") {
      await publishQueueUpdate(sessionId);
      return NextResponse.json({
        ok: true,
        queued: true,
        title: updatedSession.title,
        message: serializeChatMessage(userMessageWithAttachments!),
      });
    }

    // Steered message: it is already inside the running turn. no pending
    // prompt to claim, no Redis generation to register (the run is active),
    // and the client's SSE connection is already observing this run. The
    // `steered` flag tells the client a tool approval was denied for this.
    if (interruptMode === "steered") {
      return NextResponse.json({
        ok: true,
        queued: false,
        steered: true,
        title: updatedSession.title,
        streamUrl: `/api/chat/sessions/${sessionId}/stream`,
        message: serializeChatMessage(userMessageWithAttachments!),
      });
    }

    // Register in Redis so the 409 guard works before the SSE connection is made.
    // Cleared when the run settles, fails, or is stopped.
    await registerActiveSession(authResult.userId, sessionId);

    // Claim the prompt: the SSE connection for this message is the expected
    // prompter. The stream route atomically claims this key. exactly one
    // connection prompts, all others observe.
    await setPendingPrompt(sessionId, userMessage.id);

    // Return stream URL and the saved message for client-side replacement
    return NextResponse.json({
      ok: true,
      queued: false,
      title: updatedSession.title,
      streamUrl: `/api/chat/sessions/${sessionId}/stream`,
      message: serializeChatMessage(userMessageWithAttachments!),
    });
  } catch (err) {
    console.error("POST /api/chat/sessions/:sessionId/messages error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Failed to process message: ${err.message}`
            : "Internal server error",
      },
      { status: 500 },
    );
  } finally {
    if (sendClaimHeld) await releaseSendTurn(sessionId);
  }
}

/**
 * DELETE /api/chat/sessions/:sessionId/messages. Delete a message
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;

  const url = new URL(request.url);
  const messageId = url.searchParams.get("id");

  if (!messageId) {
    return NextResponse.json({ error: "Message ID is required" }, { status: 400 });
  }

  // The message has to belong to this chat before any of its files are touched:
  // a message id from another chat of the same account is not ours to delete.
  const message = await prisma.chatMessage.findFirst({
    where: { id: messageId, sessionId },
    select: { toolCalls: true },
  });
  if (!message) {
    return NextResponse.json({ error: "Message not found" }, { status: 404 });
  }

  const attachments = await prisma.chatAttachment.findMany({
    where: { messageId },
    select: { storagePath: true },
  });
  const storagePaths = [
    ...attachments.map((a) => a.storagePath),
    ...(await renderedImagesToDelete({
      userId: authResult.userId,
      paths: [...new Set(renderedImagePaths(message.toolCalls))],
      excluded: { messageId },
    })),
  ];

  // Delete image files from disk. throws if any deletion fails
  if (storagePaths.length > 0) {
    try {
      await deleteAllImages(authResult.userId, storagePaths);
    } catch (err) {
      console.error(
        `Failed to delete images for message ${messageId}:`,
        err instanceof Error ? err.message : err,
      );
      return NextResponse.json(
        {
          error: "Failed to delete attached images",
          detail: err instanceof Error ? err.message : String(err),
        },
        { status: 500 },
      );
    }
  }

  await prisma.chatMessage.deleteMany({
    where: { sessionId, id: messageId },
  });

  // Deleting a message modifies the conversation. advance lastActivityAt so
  // the chat reflects the modification in the list ordering.
  await prisma.chatSession
    .update({
      where: { id: sessionId },
      data: { lastActivityAt: new Date() },
    })
    .catch((err) => {
      console.error(`Failed to bump lastActivityAt after deleting message ${messageId}:`, err);
    });

  return NextResponse.json({ ok: true });
}
