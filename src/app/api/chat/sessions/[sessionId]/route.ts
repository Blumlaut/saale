import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireChatSessionOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { autoDeleteChatSession } from "@/lib/chat/delete-session";
import { Prisma } from "@prisma/client";
import { syncPooledAgentSession } from "@/lib/pi/sync-pooled-session";
import { loadChatToolConfigState } from "@/lib/chat/tool-config";
import { sparseToolConfig } from "@/lib/pi/tool-config";
import { withChatSessionAccess } from "@/lib/chat/route";
import { isSessionPinned, setSessionPinned } from "@/lib/chat/pins";
import { projectFileTarget } from "@/lib/cowork/types";

/**
 * GET /api/chat/sessions/:sessionId. Get session details
 */
export const GET = withChatSessionAccess(
  async ({ session, userId, viewerId, isOwner, canManage }) => {
    const [tools, pinned] = await Promise.all([
      loadChatToolConfigState(userId, session),
      isSessionPinned(viewerId, session.id),
    ]);
    const visible = isOwner
      ? session
      : {
          id: session.id,
          title: session.title,
          titleSource: session.titleSource,
          temporary: session.temporary,
          modelProvider: session.modelProvider,
          modelName: session.modelName,
          thinkingLevel: session.thinkingLevel,
          messageCount: session.messageCount,
          projectId: session.projectId,
          parentSessionId: session.parentSessionId,
          agentRole: session.agentRole,
          origin: session.origin,
          archivedAt: session.archivedAt,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          lastActivityAt: session.lastActivityAt,
          lastSeenAt: session.lastSeenAt,
        };
    return NextResponse.json({
      session: {
        ...visible,
        pinned,
        toolConfig: tools.effective,
        fileTarget: session.projectId ? projectFileTarget(session.projectId) : "user",
        isOwner,
        canManage,
        createdAt: session.createdAt.toISOString(),
        updatedAt: session.updatedAt.toISOString(),
      },
    });
  },
);

/**
 * PATCH /api/chat/sessions/:sessionId. Update session (title, model, etc.)
 */
export const PATCH = withChatSessionAccess(
  async ({ request, sessionId, session, userId, viewerId, isOwner, canManage }) => {
    const body = await request.json();
    const { title, temporary, pinned, modelProvider, modelName, thinkingLevel, toolConfig } = body;
    const pinRequested = typeof pinned === "boolean" ? pinned : undefined;
    const currentPinned = await isSessionPinned(viewerId, sessionId);

    // A temporary chat deletes itself on leave, so only its owner picks that.
    if (!isOwner && typeof temporary === "boolean" && temporary !== session.temporary) {
      return NextResponse.json(
        { error: "Only the chat owner can change whether it is temporary" },
        { status: 403 },
      );
    }
    if (!canManage && typeof title === "string" && title && title !== session.title) {
      return NextResponse.json(
        { error: "Only the chat owner or creator can rename this chat" },
        { status: 403 },
      );
    }
    if (!isOwner && toolConfig !== undefined) {
      return NextResponse.json(
        { error: "Only the chat owner can change its tool settings" },
        { status: 403 },
      );
    }

    // Build data only for fields that actually differ from current values (skip unchanged to avoid touching updatedAt)
    const data: Record<string, unknown> = {};
    if (title && title !== session.title) {
      data.title = title;
      data.titleSource = "user";
    }
    if (typeof temporary === "boolean" && temporary !== session.temporary)
      data.temporary = temporary;
    // null clears the chat's own pick, so it answers with the model Settings names.
    if (modelProvider === null) {
      if (session.modelProvider !== null) data.modelProvider = null;
    } else if (modelProvider && modelProvider !== session.modelProvider) {
      data.modelProvider = modelProvider;
    }
    if (modelName === null) {
      if (session.modelName !== null) data.modelName = null;
    } else if (modelName && modelName !== session.modelName) {
      data.modelName = modelName;
    }
    if (thinkingLevel && thinkingLevel !== session.thinkingLevel)
      data.thinkingLevel = thinkingLevel;
    if (toolConfig !== undefined) {
      // The body carries only the categories the caller switched. Compare each
      // against what the chat would have without its own switch, so flipping back
      // to the project's value drops the chat's override instead of pinning it.
      const patch = sparseToolConfig(toolConfig);
      if (Object.keys(patch).length > 0) {
        const state = await loadChatToolConfigState(userId, session);
        const next = { ...state.overrides };
        for (const [key, value] of Object.entries(patch)) {
          const category = key as keyof typeof state.base;
          if (value === state.base[category]) delete next[category];
          else next[category] = value;
        }
        if (JSON.stringify(next) !== JSON.stringify(state.overrides)) {
          data.toolConfig =
            Object.keys(next).length > 0 ? (next as Prisma.InputJsonValue) : Prisma.DbNull;
        }
      }
    }

    // A user-initiated change (e.g. renaming the chat) is real activity
    // advance lastActivityAt so the session list reflects the modification.
    if (Object.keys(data).length > 0) {
      data.lastActivityAt = new Date();
    }

    const updated =
      Object.keys(data).length > 0
        ? await prisma.chatSession.update({
            where: { id: sessionId, userId },
            data,
          })
        : session;

    if (pinRequested !== undefined && pinRequested !== currentPinned) {
      await setSessionPinned(viewerId, sessionId, pinRequested);
    }

    await syncPooledAgentSession({
      userId,
      sessionId,
      previous: session,
      updated,
    });

    return NextResponse.json({
      session: {
        id: updated.id,
        title: updated.title,
        pinned: pinRequested ?? currentPinned,
        modelProvider: updated.modelProvider,
        modelName: updated.modelName,
        thinkingLevel: updated.thinkingLevel,
        toolConfig: updated.toolConfig,
        fileTarget: updated.projectId ? projectFileTarget(updated.projectId) : "user",
        isOwner,
        canManage,
      },
    });
  },
);

/**
 * POST /api/chat/sessions/:sessionId. Method override for sendBeacon (DELETE via POST)
 * sendBeacon only supports POST, so we accept _method=DELETE in the body.
 *
 * This is the path the chat takes on its way out of the browser (unmount, tab
 * close), so it is a *request* to delete an abandoned chat, not an order: the
 * server re-checks that nothing is running or being built before removing
 * anything, and always answers 200. the browser is not listening, and a chat
 * the user is still owed an answer in must never be the casualty of a stale
 * client guess (see `autoDeleteChatSession`).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const formData = await request.formData();
  if (formData.get("_method") !== "DELETE") {
    return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
  }

  const { sessionId } = await params;
  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;

  try {
    const result = await autoDeleteChatSession(authResult.userId, sessionId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    // A dirty worktree refuses the delete. the chat stays, which is the point.
    console.error(`Failed to auto-delete chat session ${sessionId}:`, err);
    return NextResponse.json({ ok: false });
  }
}
