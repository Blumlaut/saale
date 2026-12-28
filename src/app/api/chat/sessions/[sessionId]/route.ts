import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireChatSessionOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { autoDeleteChatSession } from "@/lib/chat/delete-session";
import { Prisma } from "@prisma/client";
import { syncPooledAgentSession } from "@/lib/pi/sync-pooled-session";
import { loadChatToolConfigState } from "@/lib/chat/tool-config";
import { sparseToolConfig } from "@/lib/pi/tool-config";

/**
 * GET /api/chat/sessions/:sessionId. Get session details
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;

  const tools = await loadChatToolConfigState(authResult.userId, authResult.session);
  return NextResponse.json({
    session: {
      ...authResult.session,
      toolConfig: tools.effective,
      createdAt: authResult.session.createdAt.toISOString(),
      updatedAt: authResult.session.updatedAt.toISOString(),
    },
  });
}

/**
 * PATCH /api/chat/sessions/:sessionId. Update session (title, model, etc.)
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const authResult = await requireChatSessionOwner(sessionId);
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const { title, temporary, pinned, modelProvider, modelName, thinkingLevel, toolConfig } = body;

  // Build data only for fields that actually differ from current values (skip unchanged to avoid touching updatedAt)
  const data: Record<string, unknown> = {};
  if (title && title !== authResult.session.title) {
    data.title = title;
    data.titleSource = "user";
  }
  if (typeof temporary === "boolean" && temporary !== authResult.session.temporary)
    data.temporary = temporary;
  if (typeof pinned === "boolean" && pinned !== authResult.session.pinned) data.pinned = pinned;
  // null clears the chat's own pick, so it answers with the model Settings names.
  if (modelProvider === null) {
    if (authResult.session.modelProvider !== null) data.modelProvider = null;
  } else if (modelProvider && modelProvider !== authResult.session.modelProvider) {
    data.modelProvider = modelProvider;
  }
  if (modelName === null) {
    if (authResult.session.modelName !== null) data.modelName = null;
  } else if (modelName && modelName !== authResult.session.modelName) {
    data.modelName = modelName;
  }
  if (thinkingLevel && thinkingLevel !== authResult.session.thinkingLevel)
    data.thinkingLevel = thinkingLevel;
  if (toolConfig !== undefined) {
    // The body carries only the categories the caller switched. Compare each
    // against what the chat would have without its own switch, so flipping back
    // to the project's value drops the chat's override instead of pinning it.
    const patch = sparseToolConfig(toolConfig);
    if (Object.keys(patch).length > 0) {
      const state = await loadChatToolConfigState(authResult.userId, authResult.session);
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
  // Pinning is not: it must not move a chat's place in the list.
  if (Object.keys(data).some((field) => field !== "pinned")) {
    data.lastActivityAt = new Date();
  }

  const updated =
    Object.keys(data).length > 0
      ? await prisma.chatSession.update({
          where: { id: sessionId },
          data,
        })
      : authResult.session;

  await syncPooledAgentSession({
    userId: authResult.userId,
    sessionId,
    previous: authResult.session,
    updated,
  });

  return NextResponse.json({
    session: {
      id: updated.id,
      title: updated.title,
      pinned: updated.pinned,
      modelProvider: updated.modelProvider,
      modelName: updated.modelName,
      thinkingLevel: updated.thinkingLevel,
      toolConfig: updated.toolConfig,
    },
  });
}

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
