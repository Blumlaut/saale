/**
 * Access to projects shared between accounts.
 *
 * The owner stays on `CoderProject.userId`: workspace, API keys, settings and
 * tools are theirs. A member reaches the owner's workspace through a
 * `CoderProjectMember` row. Every query here takes the viewer's id and answers
 * null when they have no business with the project or chat.
 */

import type { ChatSession } from "@prisma/client";
import { prisma } from "@/lib/db";
import { notifyUser } from "@/lib/notifications/notify";
import { loadChatToolConfigState } from "@/lib/chat/tool-config";
import { TOOL_CATEGORIES } from "@/lib/pi/tool-categories";
import { normalizeProjectKind, type ProjectKind } from "@/lib/coder/project-kind";
import { normalizeChatMode, type ChatMode } from "@/lib/coder/checkout";
import { CoworkError } from "./error";
import type { ChatParticipant, ProjectMemberSummary, ProjectMembers } from "./types";
import { PARTICIPANT_SELECT } from "./participant-select";

/** The longest identifier an invite form may send. */
const MAX_IDENTIFIER_LENGTH = 200;

function participant(row: {
  id: string;
  name: string | null;
  username: string | null;
  image: string | null;
}): ChatParticipant {
  return {
    id: row.id,
    name: row.name?.trim() || row.username || "Saale user",
    image: row.image,
  };
}

function memberSummary(row: {
  id: string;
  name: string | null;
  username: string | null;
  image: string | null;
}): ProjectMemberSummary {
  return { ...participant(row), username: row.username };
}

/** What a viewer may do with a project. */
export interface ProjectAccess {
  project: {
    id: string;
    userId: string;
    name: string;
    slug: string;
    repoPath: string;
    originUrl: string | null;
    defaultBranch: string;
    kind: ProjectKind;
    chatMode: ChatMode;
  };
  ownerId: string;
  isOwner: boolean;
}

/**
 * A project the viewer owns or was added to.
 *
 * A guessed project id belonging to somebody else reads as absent, the same
 * answer as one that does not exist.
 */
export async function resolveProjectAccess(
  viewerId: string,
  projectId: string,
): Promise<ProjectAccess | null> {
  const project = await prisma.coderProject.findFirst({
    where: {
      id: projectId,
      OR: [{ userId: viewerId }, { members: { some: { userId: viewerId } } }],
    },
    select: {
      id: true,
      userId: true,
      name: true,
      slug: true,
      repoPath: true,
      originUrl: true,
      defaultBranch: true,
      kind: true,
      chatMode: true,
    },
  });
  if (!project) return null;
  return {
    project: {
      id: project.id,
      userId: project.userId,
      name: project.name,
      slug: project.slug,
      repoPath: project.repoPath,
      originUrl: project.originUrl,
      defaultBranch: project.defaultBranch,
      kind: normalizeProjectKind(project.kind),
      chatMode: normalizeChatMode(project.chatMode),
    },
    ownerId: project.userId,
    isOwner: project.userId === viewerId,
  };
}

/** A chat and what the viewer of it may do. */
export interface ChatAccess {
  session: ChatSession;
  /** The account the chat's workspace and agent belong to. */
  ownerId: string;
  viewerId: string;
  projectId: string | null;
  isOwner: boolean;
  /** Owner, or the member who opened the chat. */
  canManage: boolean;
}

/**
 * A chat the viewer owns, or one in a project shared with them.
 *
 * A normal chat is only ever the owner's. A project chat is the project owner's
 * row that every member of the project can reach.
 */
export async function resolveChatAccess(
  viewerId: string,
  sessionId: string,
): Promise<ChatAccess | null> {
  const session = await prisma.chatSession.findFirst({
    where: {
      id: sessionId,
      OR: [
        { userId: viewerId },
        { projectId: { not: null }, project: { members: { some: { userId: viewerId } } } },
      ],
    },
  });
  if (!session) return null;

  const isOwner = session.userId === viewerId;
  return {
    session,
    ownerId: session.userId,
    viewerId,
    projectId: session.projectId,
    isOwner,
    canManage: isOwner || session.createdById === viewerId,
  };
}

/**
 * Add a member to a project by exact email or username.
 *
 * Only the project owner may invite. One identifier is matched exactly, and a
 * miss answers "No account found". The endpoint never lists accounts.
 */
export async function addProjectMember(
  ownerId: string,
  projectId: string,
  identifier: string,
): Promise<ProjectMemberSummary> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId: ownerId },
    select: { id: true, name: true },
  });
  if (!project) throw new CoworkError("Not found", 404);

  const cleaned = identifier.trim();
  if (!cleaned) throw new CoworkError("Enter an email or username", 400);
  if (cleaned.length > MAX_IDENTIFIER_LENGTH) {
    throw new CoworkError(`An email or username is at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }

  const target = await prisma.user.findFirst({
    where: {
      OR: [
        { email: { equals: cleaned, mode: "insensitive" } },
        { username: { equals: cleaned.toLowerCase() } },
      ],
    },
    select: PARTICIPANT_SELECT,
  });
  if (!target) throw new CoworkError("No account found", 404);
  if (target.id === ownerId) throw new CoworkError("You already own this project", 400);

  try {
    await prisma.coderProjectMember.create({
      data: { projectId: project.id, userId: target.id },
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002") {
      throw new CoworkError("That account is already on this project", 409);
    }
    console.error(`Failed to add user ${target.id} to project ${projectId}:`, err);
    throw err;
  }

  const owner = await prisma.user.findUnique({
    where: { id: ownerId },
    select: { name: true, username: true },
  });
  const ownerName = owner?.name?.trim() || owner?.username || "A Saale user";

  await notifyUser({
    userId: target.id,
    category: "collab",
    title: "You were added to a project",
    body: `${ownerName} added you to ${project.name}.`,
    url: `/dashboard/coder/${project.id}`,
    tag: `project-added:${project.id}`,
    inApp: true,
  });

  return memberSummary(target);
}

/**
 * Remove a member from a project, or let a member leave.
 *
 * The owner may remove any member except themselves. A member may remove only
 * themselves.
 */
export async function removeProjectMember(
  actorId: string,
  projectId: string,
  memberId: string,
): Promise<void> {
  const project = await prisma.coderProject.findUnique({
    where: { id: projectId },
    select: { id: true, userId: true },
  });
  if (!project) throw new CoworkError("Not found", 404);

  if (actorId !== project.userId && actorId !== memberId) {
    throw new CoworkError("Only the project owner can remove members", 403);
  }
  if (memberId === project.userId) {
    throw new CoworkError("The project owner cannot be removed", 400);
  }

  const removed = await prisma.coderProjectMember.deleteMany({
    where: { projectId, userId: memberId },
  });
  if (removed.count === 0) throw new CoworkError("Not a member of this project", 404);
}

/** Who owns a project and who it is shared with. */
export async function listProjectMembers(projectId: string): Promise<ProjectMembers | null> {
  const project = await prisma.coderProject.findUnique({
    where: { id: projectId },
    select: {
      userId: true,
      user: { select: PARTICIPANT_SELECT },
      members: {
        orderBy: { createdAt: "asc" },
        select: { user: { select: PARTICIPANT_SELECT } },
      },
    },
  });
  if (!project) return null;

  return {
    owner: memberSummary(project.user),
    members: project.members.map((row) => memberSummary(row.user)),
  };
}

/**
 * The tool categories a project's chats start with, for the warning an owner
 * sees before inviting someone.
 */
export async function projectToolCategories(
  ownerId: string,
  projectId: string,
): Promise<Array<{ key: string; label: string }>> {
  const state = await loadChatToolConfigState(ownerId, {
    projectId,
    toolConfig: null,
  });
  return TOOL_CATEGORIES.filter((category) => state.effective[category.key] !== false).map(
    (category) => ({ key: category.key, label: category.label }),
  );
}

/** The participant shape of a user row, for callers that resolve one already. */
export function toChatParticipant(row: {
  id: string;
  name: string | null;
  username: string | null;
  image: string | null;
}): ChatParticipant {
  return participant(row);
}
