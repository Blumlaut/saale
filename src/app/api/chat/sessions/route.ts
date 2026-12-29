import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { normalizeThinkingLevelSetting } from "@/lib/pi/thinking-levels";
import { createChatSessionRow } from "@/lib/chat/create-session";
import { withSession } from "@/lib/chat/route";
import { resolveProjectAccess } from "@/lib/cowork/access";
import { participantsBySession } from "@/lib/cowork/participants";
import { unreadSessionIds } from "@/lib/cowork/seen";
import { getActiveSessions } from "@/lib/redis";
import { LISTED_CHAT_WHERE } from "@/lib/chat/subagents";
import { pinnedSessionIds, pinnedSessionIdsWhere } from "@/lib/chat/pins";

/**
 * GET /api/chat/sessions. List user's chat sessions
 *
 * A chat with a `projectId` belongs to a coder project; without the query
 * parameter only normal chats are listed, so coder chats never show up in the
 * chat view. With it, the project's coder chats are listed instead, along with
 * the project the list's header names.
 *
 * `archived=1` lists the chats that were put away instead, the most recently
 * archived on top. The live answer counts them, so the list can offer the fold
 * without reading it.
 */
export const GET = withSession(async ({ request, userId }) => {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  const archived = searchParams.get("archived") === "1";

  const access = projectId ? await resolveProjectAccess(userId, projectId) : null;
  if (projectId && !access) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const ownerId = access?.ownerId ?? userId;

  // A shared project's chats belong to its owner, so the whole project is
  // listed instead of filtering by the viewer.
  const scope: Prisma.ChatSessionWhereInput = {
    ...(access ? { projectId: access.project.id } : { userId, projectId: null }),
    ...LISTED_CHAT_WHERE,
    archivedAt: archived ? { not: null } : null,
  };

  // Pinned chats of this viewer stay on top, even past the 50-row cut.
  const pinnedIds = archived ? [] : await pinnedSessionIdsWhere(userId, scope);
  const sessionSelect = {
    id: true,
    userId: true,
    createdById: true,
    title: true,
    temporary: true,
    messageCount: true,
    createdAt: true,
    updatedAt: true,
    lastActivityAt: true,
    lastSeenAt: true,
    origin: true,
    projectId: true,
    archivedAt: true,
    coderWorktree: { select: { branch: true } },
    // A child the server is already removing is not one the fold offers.
    _count: { select: { scriptWatchers: true, subagents: { where: { deletingAt: null } } } },
    deletingAt: true,
    archivingAt: true,
    deleteError: true,
    deleteErrorCode: true,
    archiveError: true,
    archiveErrorCode: true,
  } as const;

  const [sessions, archivedCount] = await Promise.all([
    archived
      ? prisma.chatSession.findMany({
          where: scope,
          // Archived chats read newest archive first.
          orderBy: [{ archivedAt: "desc" }],
          take: 50,
          select: sessionSelect,
        })
      : (async () => {
          if (pinnedIds.length === 0) {
            return prisma.chatSession.findMany({
              where: scope,
              // Sort by real chat activity (messages sent, title edited). NOT
              // updatedAt, which is bumped by tool state and background jobs.
              orderBy: [{ lastActivityAt: "desc" }],
              take: 50,
              select: sessionSelect,
            });
          }
          const [pinned, rest] = await Promise.all([
            prisma.chatSession.findMany({
              where: { ...scope, id: { in: pinnedIds } },
              orderBy: [{ lastActivityAt: "desc" }],
              take: 50,
              select: sessionSelect,
            }),
            prisma.chatSession.findMany({
              where: { ...scope, id: { notIn: pinnedIds } },
              orderBy: [{ lastActivityAt: "desc" }],
              take: 50,
              select: sessionSelect,
            }),
          ]);
          return [...pinned, ...rest].slice(0, 50);
        })(),
    archived
      ? Promise.resolve(0)
      : prisma.chatSession.count({
          where: { ...scope, archivedAt: { not: null } },
        }),
  ]);
  const pinned = archived
    ? await pinnedSessionIds(
        userId,
        sessions.map((session) => session.id),
      )
    : new Set(pinnedIds);

  // Source of truth: Redis tracks active generations (ephemeral. cleared on crash).
  const [activeSessionIds, unreadIds, participants] = await Promise.all([
    getActiveSessions(ownerId),
    unreadSessionIds(userId, sessions),
    participantsBySession(
      sessions.map((s) => ({ id: s.id, userId: s.userId })),
      userId,
    ),
  ]);

  return NextResponse.json({
    // What the list's header names for a project's chats. A normal chat list
    // has no project to name.
    project: access
      ? {
          id: access.project.id,
          name: access.project.name,
          slug: access.project.slug,
          defaultBranch: access.project.defaultBranch,
        }
      : null,
    // How many chats the archive holds, so the list's fold is only offered when
    // there is something behind it.
    archivedCount,
    sessions: sessions.map((s) => ({
      // Everyone who posted in the chat, the viewer included.
      participants: participants.get(s.id) ?? [],
      // Owner, or the member who opened the chat.
      canManage: s.userId === userId || s.createdById === userId,
      id: s.id,
      title: s.title,
      temporary: s.temporary,
      pinned: pinned.has(s.id),
      messageCount: s.messageCount,
      watcherCount: s._count.scriptWatchers,
      // A chat that started subagents folds them under itself.
      subagentCount: s._count.subagents,
      isGenerating: activeSessionIds.has(s.id),
      // A chat with activity since the viewer last had it on screen wears a dot.
      unread: unreadIds.has(s.id),
      // The chat is on its way out: the list greys the row and stops offering it.
      deleting: s.deletingAt !== null,
      // An archive is on its way in: the row stays greyed until it lands.
      archiving: s.archivingAt !== null,
      // Why the last attempt stopped, for the mark that explains it.
      deleteError: s.deleteError,
      deleteErrorCode: s.deleteErrorCode,
      // Why the last archive stopped, for the mark that explains it.
      archiveError: s.archiveError,
      archiveErrorCode: s.archiveErrorCode,
      origin: s.origin,
      worktree: s.coderWorktree ? { branch: s.coderWorktree.branch } : null,
      // An archived project chat lost its checkout, so it cannot come back.
      archived: s.archivedAt !== null,
      canUnarchive: s.projectId === null,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      lastActivityAt: s.lastActivityAt.toISOString(),
    })),
  });
});

/**
 * POST /api/chat/sessions. Create a new chat session
 *
 * `projectId` makes it a coder chat. The project is checked against the user
 * here, so a guessed id cannot attach a chat to someone else's repo.
 */
export const POST = withSession(async ({ request, userId }) => {
  const body = await request.json();
  const { title, temporary, modelProvider, modelName, thinkingLevel, toolConfig, projectId } = body;

  let ownedProject: string | null = null;
  let ownerId = userId;
  let createdById: string | undefined;
  if (projectId !== undefined && projectId !== null) {
    if (typeof projectId !== "string") {
      return NextResponse.json({ error: "projectId must be a string" }, { status: 400 });
    }
    const access = await resolveProjectAccess(userId, projectId);
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    ownedProject = access.project.id;
    ownerId = access.ownerId;
    if (ownerId !== userId) createdById = userId;
  }
  if (createdById && temporary) {
    return NextResponse.json(
      { error: "Only the workspace owner can create temporary chats" },
      { status: 403 },
    );
  }
  if (createdById && toolConfig !== undefined) {
    return NextResponse.json(
      { error: "Only the workspace owner can set a chat's tool config" },
      { status: 403 },
    );
  }

  const chatSession = await createChatSessionRow(ownerId, {
    title,
    temporary: !!temporary,
    modelProvider,
    modelName,
    thinkingLevel: normalizeThinkingLevelSetting(thinkingLevel),
    toolConfig: createdById ? undefined : toolConfig,
    projectId: ownedProject,
    createdById,
  });

  return NextResponse.json({
    session: {
      id: chatSession.id,
      title: chatSession.title,
      createdAt: chatSession.createdAt.toISOString(),
    },
  });
});
