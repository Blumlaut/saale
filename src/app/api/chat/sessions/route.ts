import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { normalizeThinkingLevelSetting } from "@/lib/pi/thinking-levels";
import { createChatSessionRow } from "@/lib/chat/create-session";
import { getProjectSettings, ownedProjectId } from "@/lib/coder/projects";
import { getActiveSessions } from "@/lib/redis";
import { LISTED_CHAT_WHERE } from "@/lib/chat/subagents";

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
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId");
  const archived = searchParams.get("archived") === "1";

  const project = projectId ? await getProjectSettings(authResult.user.id, projectId) : null;
  if (projectId && !project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const scope = {
    userId: authResult.user.id,
    projectId,
    ...LISTED_CHAT_WHERE,
    archivedAt: archived ? { not: null } : null,
  };

  const [sessions, archivedCount] = await Promise.all([
    prisma.chatSession.findMany({
      where: scope,
      // Sort by real chat activity (messages sent, title edited). NOT
      // updatedAt, which is bumped by tool state and background jobs. Pinned
      // chats come first so the cut never drops one off the list.
      orderBy: archived
        ? [{ archivedAt: "desc" }]
        : [{ pinned: "desc" }, { lastActivityAt: "desc" }],
      take: 50,
      select: {
        id: true,
        title: true,
        temporary: true,
        pinned: true,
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
      },
    }),
    archived
      ? Promise.resolve(0)
      : prisma.chatSession.count({
          where: { ...scope, archivedAt: { not: null } },
        }),
  ]);

  // Source of truth: Redis tracks active generations (ephemeral. cleared on crash).
  const activeSessionIds = await getActiveSessions(authResult.user.id);

  return NextResponse.json({
    // What the list's header names for a project's chats. A normal chat list
    // has no project to name.
    project: project
      ? {
          id: project.id,
          name: project.name,
          slug: project.slug,
          defaultBranch: project.defaultBranch,
        }
      : null,
    // How many chats the archive holds, so the list's fold is only offered when
    // there is something behind it.
    archivedCount,
    sessions: sessions.map((s) => ({
      id: s.id,
      title: s.title,
      temporary: s.temporary,
      pinned: s.pinned,
      messageCount: s.messageCount,
      watcherCount: s._count.scriptWatchers,
      // A chat that started subagents folds them under itself.
      subagentCount: s._count.subagents,
      isGenerating: activeSessionIds.has(s.id),
      // A chat with activity since the user last had it on screen wears a dot.
      unread: s.lastSeenAt === null || s.lastActivityAt > s.lastSeenAt,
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
}

/**
 * POST /api/chat/sessions. Create a new chat session
 *
 * `projectId` makes it a coder chat. The project is checked against the user
 * here, so a guessed id cannot attach a chat to someone else's repo.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const { title, temporary, modelProvider, modelName, thinkingLevel, toolConfig, projectId } = body;

  let ownedProject: string | null = null;
  if (projectId !== undefined && projectId !== null) {
    if (typeof projectId !== "string") {
      return NextResponse.json({ error: "projectId must be a string" }, { status: 400 });
    }
    ownedProject = await ownedProjectId(authResult.user.id, projectId);
    if (!ownedProject) return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const chatSession = await createChatSessionRow(authResult.user.id, {
    title,
    temporary: !!temporary,
    modelProvider,
    modelName,
    thinkingLevel: normalizeThinkingLevelSetting(thinkingLevel),
    toolConfig,
    projectId: ownedProject,
  });

  return NextResponse.json({
    session: {
      id: chatSession.id,
      title: chatSession.title,
      createdAt: chatSession.createdAt.toISOString(),
    },
  });
}
