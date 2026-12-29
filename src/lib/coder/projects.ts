/**
 * Coder projects: one git repo per project, inside the user's workspace.
 *
 * Creating a project is the only place the app writes a repo into a workspace.
 * The `.gitconfig` goes down first, because a commit without an identity fails
 * inside the container and the model would spend a turn discovering it; then
 * `git init` or `git clone` runs in the container; only then does the row
 * exist, so a failed clone leaves no half-project in the list to clean up.
 *
 * Every query takes `userId`, and every directory is re-checked against
 * `projects/` before git sees it, because the stored path is what reaches a
 * shell.
 */

import type { CoderProject, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ensureWorkspaceDirectory, writeWorkspaceFile } from "@/lib/sandbox/workspace";
import { GitError, cloneRepo, initRepo, refSha, runGit } from "./git";
import { ensureGitconfig, gitIdentityFor } from "./gitconfig";
import { CHAT_MODES, normalizeChatMode, type ChatMode } from "./checkout";
import { normalizeProjectKind, type ProjectKind } from "./project-kind";
import { splitModelReference } from "@/lib/pi/model-ref";
import {
  MAX_TRIAGE_TIMEOUT_MINUTES,
  MIN_TRIAGE_TIMEOUT_MINUTES,
} from "@/lib/coder/issue-triage-rules";
import { sparseToolConfig } from "@/lib/pi/tool-config";
import { LIVE_CHAT_WHERE } from "@/lib/chat/subagents";
import { TRIAGE_CHAT_ORIGIN } from "@/lib/chat/origins";
import type { ToolCategoryKey } from "@/lib/pi/tool-categories";
import { syncProjectChatSessions } from "@/lib/pi/sync-pooled-session";
import { getActiveSessions } from "@/lib/redis";
import { resolveProjectAccess, toChatParticipant } from "@/lib/cowork/access";
import { PARTICIPANT_SELECT } from "@/lib/cowork/participant-select";
import { participantsBySession } from "@/lib/cowork/participants";
import { unreadSessionIds } from "@/lib/cowork/seen";
import { pinnedSessionIds } from "@/lib/chat/pins";
import type { ChatParticipant } from "@/lib/cowork/types";
import { CoderProjectError } from "./project-error";
import {
  excludeEnvFiles,
  parseEnvFiles,
  parseSetupScript,
  storedEnvFiles,
  writeEnvFiles,
  type EnvFile,
} from "./project-config";

export { CoderProjectError } from "./project-error";
import {
  PROJECTS_DIR,
  coderWorkspaceRoot,
  projectRepoPath,
  resolveCoderPath,
  workspaceDirectoryExists,
} from "./paths";
import { isCoderSlug, repoSlugFromUrl, toCoderSlug, uniqueSlug } from "./slug";
import { newId } from "@/lib/ids";

/** Branch a fresh repo starts on, and the fallback for a detached clone. */
const DEFAULT_BRANCH = "main";

/** `CoderProject.name` is a VarChar(100). */
const MAX_NAME_LENGTH = 100;

/** Long enough for a deep forge URL, short enough to be a URL. */
const MAX_CLONE_URL_LENGTH = 2048;

/** A conflicting slug is retried this many times before giving up. */
const MAX_SLUG_ATTEMPTS = 3;

const SETTINGS_SELECT = {
  id: true,
  name: true,
  slug: true,
  repoPath: true,
  defaultBranch: true,
  originUrl: true,
  envFiles: true,
  setupScript: true,
  toolConfig: true,
  chatMode: true,
  kind: true,
  triageEnabled: true,
  triageModel: true,
  triageTimeoutMinutes: true,
  triageLabels: true,
} as const;

/** The columns a chat row shows, wherever one is listed. */
const CHAT_ROW_SELECT = {
  id: true,
  // Who the chat belongs to and who opened it decide what the viewer may do.
  userId: true,
  createdById: true,
  title: true,
  lastActivityAt: true,
  lastSeenAt: true,
  origin: true,
  prNumber: true,
  prState: true,
  prDraft: true,
  prUrl: true,
  prCheckedAt: true,
  deletingAt: true,
  archivingAt: true,
  deleteError: true,
  deleteErrorCode: true,
  archiveError: true,
  archiveErrorCode: true,
  coderWorktree: { select: { path: true, branch: true, status: true } },
} as const;

/** Worktree rows in this state count towards a project's worktrees. */
const WORKTREE_STATUS_ACTIVE = "active";

/** Chats the project list shows under a project before it sends you to the project. */
export const CHATS_PER_PROJECT = 3;

/** What a fresh repo ignores. Committed by hand; the project starts empty. */
export const DEFAULT_GITIGNORE = [
  "node_modules/",
  "dist/",
  ".env",
  ".env.*",
  "*.log",
  ".DS_Store",
  "",
].join("\n");

export interface CreateProjectInput {
  name: string;
  cloneUrl?: string | null | undefined;
  /** Documents projects share one folder, so they never take a chat mode. */
  kind?: ProjectKind | undefined;
  chatMode?: ChatMode | undefined;
  /** The branch new chats start from. Unset keeps the repo's own. */
  defaultBranch?: string | null | undefined;
  setupScript?: string | null | undefined;
  /** The tool categories its chats start with. Unset keeps the coder defaults. */
  toolConfig?: Record<string, boolean> | undefined;
}

/** A project as the list shows it. */
export interface CoderProjectSummary {
  id: string;
  name: string;
  slug: string;
  repoPath: string;
  defaultBranch: string;
  kind: ProjectKind;
  chatMode: ChatMode;
  /** Whether the viewer owns the project: false for one shared with them. */
  isOwner: boolean;
  /** The owner's account, set on a project shared with the viewer. */
  ownerId?: string | undefined;
  /** The owner as the list shows them, set on a project shared with the viewer. */
  ownerName?: string | undefined;
  /** Worktrees still checked out, so removed ones do not inflate it. */
  worktreeCount: number;
  chatCount: number;
  /** Chats with activity since the user last saw them, over ALL chats, not the fold. */
  unreadChatCount: number;
  /** Newest chat activity, null for a project nothing has run in. */
  lastActivityAt: Date | null;
  /** The latest chats, so the landing page can list them under the project. */
  chats: CoderProjectChat[];
}

/** One chat of a project, with the worktree it runs in. */
export interface CoderProjectChat {
  id: string;
  title: string;
  lastActivityAt: Date;
  /** Sticks the row to the top of this viewer's chat list. */
  pinned: boolean;
  /** Activity since the user last had the chat on screen. */
  unread: boolean;
  /** "user", or "watcher" for a chat a watcher fire opened. */
  origin: string;
  /** The chat is on its way out, so the row is greyed and goes nowhere. */
  deleting: boolean;
  /** The chat is on its way into the archive, so the row stays greyed until it lands. */
  archiving: boolean;
  /** Why the last delete of this chat stopped, and whether a retry can force it. */
  deleteError: string | null;
  deleteErrorCode: string | null;
  /** Why the last archive of this chat stopped, and whether a retry can force it. */
  archiveError: string | null;
  archiveErrorCode: string | null;
  /** Who posted in the chat, most recent first. */
  participants: ChatParticipant[];
  /** Whether the viewer may rename or delete the chat: its owner or the one who opened it. */
  canManage: boolean;
  worktree: { path: string; branch: string; status: string } | null;
  /** What `gh` last said about the branch, null when there is none. */
  pullRequest: CoderPullRequestSummary | null;
  /** When `gh` last answered, with a pull request or without one. */
  pullRequestCheckedAt: Date | null;
}

/** A pull request as a list row shows it. */
export interface CoderPullRequestSummary {
  number: number;
  /** "OPEN" | "MERGED" | "CLOSED". */
  state: string;
  draft: boolean;
  url: string;
  /** When the forge last answered, so the list can refresh what went stale. */
  checkedAt: string;
}

/** The settings the panel edits, and what the detail response carries. */
export interface ProjectSettings {
  id: string;
  name: string;
  slug: string;
  repoPath: string;
  defaultBranch: string;
  originUrl: string | null;
  /** What every worktree of this project gets. */
  envFiles: EnvFile[];
  setupScript: string | null;
  /** Which tool categories this project's chats start with, sparse. */
  toolConfig: Partial<Record<ToolCategoryKey, boolean>>;
  /** Whether chats get a worktree of their own or share the checkout. */
  chatMode: ChatMode;
  /** Code works in a checkout; documents shares one folder. */
  kind: ProjectKind;
  /** Whether Saale triages new GitHub issues on its own. */
  triageEnabled: boolean;
  /** Model the triage answers with, as "provider:model". Null follows the purpose. */
  triageModel: string | null;
  /** Minutes one triage reading may run before it is stopped. */
  triageTimeoutMinutes: number;
  /** Labels an issue must carry to be auto-triaged. Empty reads every open issue. */
  triageLabels: string[];
}

export interface CoderProjectDetail extends ProjectSettings {
  /** The owner's account: the workspace the project's chats run in. */
  ownerId: string;
  /** Whether the viewer owns the project, or reaches it as a member. */
  isOwner: boolean;
  chats: CoderProjectChat[];
}

/** One line of a name that a directory and a branch both accept. */
function cleanName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) throw new CoderProjectError("A project needs a name");
  if (cleaned.length > MAX_NAME_LENGTH) {
    throw new CoderProjectError(`A project name is at most ${MAX_NAME_LENGTH} characters`);
  }
  return cleaned;
}

/** The clone URL, refused when it is not something git can be handed. */
function cleanCloneUrl(cloneUrl: string | null | undefined): string | null {
  const url = (cloneUrl ?? "").trim();
  if (!url) return null;
  if (url.length > MAX_CLONE_URL_LENGTH) {
    throw new CoderProjectError(`A clone URL is at most ${MAX_CLONE_URL_LENGTH} characters`);
  }
  // The URL reaches a shell. shellQuote handles quoting; a control byte or a
  // newline would still make the command a different one, so it never gets in.
  if (/[\s\u0000-\u001f\u007f]/.test(url)) {
    throw new CoderProjectError("A clone URL cannot contain whitespace");
  }
  return url;
}

/** The chat mode a request asked for, refused when it is not one we know. */
export function parseChatMode(value: unknown): ChatMode {
  if (value === undefined || value === null) return "worktree";
  if (!CHAT_MODES.includes(value as ChatMode)) {
    throw new CoderProjectError(`Chat mode must be one of ${CHAT_MODES.join(", ")}`);
  }
  return value as ChatMode;
}

/** The slug a project would like, before conflicts are resolved. */
function baseSlug(name: string, cloneUrl: string | null): string {
  if (name) return toCoderSlug(name);
  return cloneUrl ? repoSlugFromUrl(cloneUrl) : "project";
}

/** The first free slug of the user's projects, read fresh each attempt. */
async function nextSlug(userId: string, base: string): Promise<string> {
  const taken = await prisma.coderProject.findMany({
    where: { userId },
    select: { slug: true },
  });
  return uniqueSlug(
    base,
    taken.map((project) => project.slug),
  );
}

/** `projects/<slug>`, refused unless the resolved path really sits there. */
function repoDirFor(userId: string, slug: string): string {
  if (!isCoderSlug(slug)) throw new CoderProjectError(`Not a project slug: ${slug}`);

  const dir = projectRepoPath(slug);
  const absolute = resolveCoderPath(userId, dir);
  if (!absolute.startsWith(`${coderWorkspaceRoot(userId)}/${PROJECTS_DIR}/`)) {
    throw new CoderProjectError(`A project must live in ${PROJECTS_DIR}/, not ${dir}`);
  }
  return dir;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Put a repo at `dir` and report the branch it tracks.
 *
 * An init commits nothing but the default `.gitignore`: git cannot create a
 * worktree from a repo with no commits at all, and a checkout without the
 * ignore file would show every `node_modules` as untracked.
 */
async function prepareRepo(
  userId: string,
  options: { dir: string; cloneUrl: string | null },
): Promise<string> {
  if (options.cloneUrl) {
    await cloneRepo(userId, { dir: options.dir, url: options.cloneUrl });
    const head = await runGit(userId, {
      cwd: options.dir,
      args: ["symbolic-ref", "--short", "HEAD"],
      allowFailure: true,
    });
    const branch = head.stdout.trim();
    return head.exitCode === 0 && branch ? branch : DEFAULT_BRANCH;
  }

  // The directory has to exist before git can run in it; a clone makes its own.
  await ensureWorkspaceDirectory(userId, options.dir, 0o770);
  await initRepo(userId, { dir: options.dir, defaultBranch: DEFAULT_BRANCH });
  await writeWorkspaceFile(userId, `${options.dir}/.gitignore`, Buffer.from(DEFAULT_GITIGNORE));
  // Committed here, because a worktree branches from a commit and it has to
  // carry the ignore file with it.
  await runGit(userId, { cwd: options.dir, args: ["add", "--", ".gitignore"] });
  await runGit(userId, { cwd: options.dir, args: ["commit", "-m", "Add .gitignore"] });
  return DEFAULT_BRANCH;
}

/**
 * Create a project: `git init` when there is no URL, a clone when there is.
 *
 * A clone of a repo whose default branch is not `main` reports that branch, so
 * a chat's worktree starts from something that exists.
 */
export async function createProject(
  userId: string,
  input: CreateProjectInput,
): Promise<CoderProject> {
  const name = cleanName(input.name);
  const cloneUrl = cleanCloneUrl(input.cloneUrl);
  const kind = normalizeProjectKind(input.kind);
  // A worktree would hide a sibling chat's edits, and a documents project is one
  // folder its chats work on together.
  const chatMode: ChatMode = kind === "docs" ? "repo" : parseChatMode(input.chatMode);
  const setupScript = parseSetupScript(input.setupScript);
  const toolConfig = sparseToolConfig(input.toolConfig);
  const branchOverride = input.defaultBranch ? cleanBranch(input.defaultBranch) : null;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, username: true, email: true },
  });
  if (!user) throw new CoderProjectError("No such user", 404);

  await ensureGitconfig(userId, gitIdentityFor(user));

  const base = baseSlug(name, cloneUrl);
  // A fresh project lands at the top of its kind, ahead of the rows already there.
  const highest = await prisma.coderProject.aggregate({
    where: { userId },
    _min: { order: true },
  });
  const order = highest._min.order === null ? 0 : highest._min.order - 1;
  let repoPath = "";
  let defaultBranch = DEFAULT_BRANCH;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const slug = await nextSlug(userId, base);

    if (!repoPath) {
      repoPath = repoDirFor(userId, slug);
      try {
        defaultBranch = await prepareRepo(userId, { dir: repoPath, cloneUrl });
        if (branchOverride && branchOverride !== defaultBranch) {
          // A clone checks out one branch and keeps the rest as `origin/*`, so
          // a branch that only the remote has is still one a chat can start from.
          const local = await refSha(userId, repoPath, branchOverride);
          const remote = local ? "" : await refSha(userId, repoPath, `origin/${branchOverride}`);
          if (!local && !remote) {
            throw new CoderProjectError(`The branch ${branchOverride} is not in this repo`);
          }
          defaultBranch = branchOverride;
        }
      } catch (err) {
        if (err instanceof GitError) {
          console.error(`Failed to prepare the repo for "${name}" (${userId}):`, err);
          throw new CoderProjectError(err.message, 502);
        }
        throw err;
      }
    }

    try {
      return await prisma.coderProject.create({
        data: {
          id: newId(),
          userId,
          name,
          slug,
          repoPath,
          originUrl: cloneUrl,
          defaultBranch,
          kind,
          chatMode,
          setupScript,
          toolConfig: toolConfig as Prisma.InputJsonValue,
          order,
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) {
        console.error(`Failed to create the project row "${name}" (${userId}):`, err);
        throw err;
      }
      // A racing create took the slug between the read and the write. The repo
      // is already on disk, so the retry keeps it and takes the next free name.
      lastError = err;
    }
  }

  console.error(
    `Gave up creating the project row "${name}" (${userId}) after a slug conflict:`,
    lastError,
  );
  throw new CoderProjectError("Could not create the project, try that name again", 409);
}

/** One chat row as the list holds it. */
type ChatRow = {
  id: string;
  userId: string;
  createdById: string | null;
  title: string;
  lastActivityAt: Date;
  lastSeenAt: Date | null;
  origin: string;
  prNumber: number | null;
  prState: string | null;
  prDraft: boolean | null;
  prUrl: string | null;
  prCheckedAt: Date | null;
  deletingAt: Date | null;
  archivingAt: Date | null;
  deleteError: string | null;
  deleteErrorCode: string | null;
  archiveError: string | null;
  archiveErrorCode: string | null;
  coderWorktree: { path: string; branch: string; status: string } | null;
};

/** The pull request on a chat's branch, as the row carries it. */
function mapPullRequest(row: ChatRow): CoderPullRequestSummary | null {
  if (row.prNumber === null || !row.prState || !row.prCheckedAt) return null;
  return {
    number: row.prNumber,
    state: row.prState,
    draft: row.prDraft === true,
    url: row.prUrl ?? "",
    checkedAt: row.prCheckedAt.toISOString(),
  };
}

/** What the viewer brings to a chat row: their read state and what they may do with it. */
interface ChatRowView {
  unread: boolean;
  pinned: boolean;
  canManage: boolean;
  participants: ChatParticipant[];
}

/** A chat row, with the worktree it runs in. */
function mapChat(row: ChatRow, view: ChatRowView): CoderProjectChat {
  return {
    id: row.id,
    title: row.title,
    lastActivityAt: row.lastActivityAt,
    unread: view.unread,
    pinned: view.pinned,
    origin: row.origin,
    deleting: row.deletingAt !== null,
    archiving: row.archivingAt !== null,
    deleteError: row.deleteError,
    deleteErrorCode: row.deleteErrorCode,
    archiveError: row.archiveError,
    archiveErrorCode: row.archiveErrorCode,
    participants: view.participants,
    canManage: view.canManage,
    worktree: row.coderWorktree,
    pullRequest: mapPullRequest(row),
    pullRequestCheckedAt: row.prCheckedAt,
  };
}

/** What a project summary is built from, whichever account the viewer is to it. */
const PROJECT_SUMMARY_SELECT = {
  id: true,
  userId: true,
  name: true,
  slug: true,
  repoPath: true,
  defaultBranch: true,
  chatMode: true,
  kind: true,
  updatedAt: true,
  worktrees: { where: { status: WORKTREE_STATUS_ACTIVE }, select: { id: true } },
  _count: { select: { chats: { where: LIVE_CHAT_WHERE } } },
  chats: {
    where: LIVE_CHAT_WHERE,
    orderBy: [{ lastActivityAt: "desc" }],
    take: CHATS_PER_PROJECT,
    select: CHAT_ROW_SELECT,
  },
} satisfies Prisma.CoderProjectSelect;

/** As above, with the account a shared project belongs to. */
const SHARED_PROJECT_SELECT = {
  ...PROJECT_SUMMARY_SELECT,
  user: { select: PARTICIPANT_SELECT },
} satisfies Prisma.CoderProjectSelect;

/** A project row a summary is built from. */
interface ProjectSummaryRow {
  id: string;
  userId: string;
  name: string;
  slug: string;
  repoPath: string;
  defaultBranch: string;
  chatMode: string;
  kind: string;
  updatedAt: Date;
  worktrees: { id: string }[];
  _count: { chats: number };
  chats: ChatRow[];
  /** Selected on a shared project only. */
  user?: {
    id: string;
    name: string | null;
    username: string | null;
    image: string | null;
  } | null;
}

/** The viewer's read state and activity over every list a query returned. */
interface ListChatState {
  unread: Set<string>;
  unreadCountByProject: Map<string, number>;
  lastActivityByProject: Map<string, Date>;
}

/**
 * The viewer's read marks over the live chats of some projects.
 *
 * The fold under a project carries a few chats. The row's dot counts every
 * unread one, so the read state is read over all of them.
 */
async function loadListChatState(
  viewerId: string,
  projectIds: readonly string[],
): Promise<ListChatState> {
  const state: ListChatState = {
    unread: new Set(),
    unreadCountByProject: new Map(),
    lastActivityByProject: new Map(),
  };
  if (projectIds.length === 0) return state;

  const sessions = await prisma.chatSession.findMany({
    where: { projectId: { in: [...projectIds] }, ...LIVE_CHAT_WHERE },
    select: { id: true, userId: true, projectId: true, lastActivityAt: true, lastSeenAt: true },
  });
  state.unread = await unreadSessionIds(viewerId, sessions);

  for (const session of sessions) {
    const projectId = session.projectId;
    if (!projectId) continue;
    const last = state.lastActivityByProject.get(projectId);
    if (!last || session.lastActivityAt > last) {
      state.lastActivityByProject.set(projectId, session.lastActivityAt);
    }
    if (!state.unread.has(session.id)) continue;
    state.unreadCountByProject.set(projectId, (state.unreadCountByProject.get(projectId) ?? 0) + 1);
  }
  return state;
}

/**
 * One summary per project row, with the viewer's read state and teammates.
 *
 * `isOwner` is the viewer's relation to every row: the list either holds the
 * projects they own or the ones shared with them.
 */
async function summarizeProjects(
  viewerId: string,
  rows: readonly ProjectSummaryRow[],
  isOwner: boolean,
  state?: ListChatState,
): Promise<CoderProjectSummary[]> {
  if (rows.length === 0) return [];

  const chatState =
    state ??
    (await loadListChatState(
      viewerId,
      rows.map((row) => row.id),
    ));
  const folded = rows.flatMap((row) => row.chats);
  const [participants, pinned] = await Promise.all([
    participantsBySession(
      folded.map((chat) => ({ id: chat.id, userId: chat.userId })),
      viewerId,
    ),
    pinnedChatsByProject(
      viewerId,
      rows.map((row) => row.id),
    ),
  ]);
  const pinnedById = pinned.pinnedIds;

  return rows.map((project) => {
    const merged = new Map<string, ChatRow>();
    for (const chat of [...(pinned.byProject.get(project.id) ?? []), ...project.chats]) {
      merged.set(chat.id, chat);
    }
    const chats = [...merged.values()]
      .sort(
        (a, b) =>
          Number(pinnedById.has(b.id)) - Number(pinnedById.has(a.id)) ||
          b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
      )
      .slice(0, CHATS_PER_PROJECT);
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      repoPath: project.repoPath,
      defaultBranch: project.defaultBranch,
      kind: normalizeProjectKind(project.kind),
      chatMode: normalizeChatMode(project.chatMode),
      isOwner,
      ...(project.user ? ownerFields(project.userId, project.user) : {}),
      worktreeCount: project.worktrees.length,
      chatCount: project._count.chats,
      unreadChatCount: chatState.unreadCountByProject.get(project.id) ?? 0,
      lastActivityAt: project.chats[0]?.lastActivityAt ?? null,
      chats: chats.map((chat) =>
        mapChat(chat, {
          unread: chatState.unread.has(chat.id),
          pinned: pinnedById.has(chat.id),
          canManage: chat.userId === viewerId || chat.createdById === viewerId,
          participants: participants.get(chat.id) ?? [],
        }),
      ),
    };
  });
}

/**
 * The chats the viewer pinned in these projects, so a pin older than the
 * project's latest fold still reaches the list.
 */
async function pinnedChatsByProject(
  viewerId: string,
  projectIds: readonly string[],
): Promise<{ byProject: Map<string, ChatRow[]>; pinnedIds: Set<string> }> {
  const byProject = new Map<string, ChatRow[]>();
  const pinnedIds = new Set<string>();
  if (projectIds.length === 0) return { byProject, pinnedIds };

  const rows = await prisma.chatSession.findMany({
    where: {
      projectId: { in: [...projectIds] },
      ...LIVE_CHAT_WHERE,
      pins: { some: { userId: viewerId } },
    },
    orderBy: [{ lastActivityAt: "desc" }],
    select: { ...CHAT_ROW_SELECT, projectId: true },
  });
  for (const row of rows) {
    if (!row.projectId) continue;
    pinnedIds.add(row.id);
    const list = byProject.get(row.projectId) ?? [];
    list.push(row);
    byProject.set(row.projectId, list);
  }
  return { byProject, pinnedIds };
}

/** The owner columns a shared summary carries. */
function ownerFields(
  ownerId: string,
  owner: NonNullable<ProjectSummaryRow["user"]>,
): { ownerId: string; ownerName: string } {
  return { ownerId, ownerName: toChatParticipant(owner).name };
}

/**
 * The user's projects, in the manual order the index shows them.
 *
 * `chats` is the fold under each project: the latest few, so the usual way back
 * into work is one click. `_count` decides whether the project has more than
 * that, and the project row is the way to the rest.
 */
export async function listProjects(userId: string): Promise<CoderProjectSummary[]> {
  const projects = await prisma.coderProject.findMany({
    where: { userId },
    orderBy: [{ order: "asc" }, { updatedAt: "desc" }],
    select: PROJECT_SUMMARY_SELECT,
  });
  return summarizeProjects(userId, projects, true);
}

/**
 * The projects other accounts have added the viewer to, latest activity first.
 *
 * A shared project's chats belong to its owner, so the viewer's read state is
 * their own, each chat names everyone who posted in it, and the summary names
 * the account whose workspace the project lives in.
 */
export async function listSharedProjects(viewerId: string): Promise<CoderProjectSummary[]> {
  const projects = await prisma.coderProject.findMany({
    where: { members: { some: { userId: viewerId } } },
    orderBy: { updatedAt: "desc" },
    select: SHARED_PROJECT_SELECT,
  });
  if (projects.length === 0) return [];

  const state = await loadListChatState(
    viewerId,
    projects.map((project) => project.id),
  );
  const ordered = [...projects].sort((a, b) => activityTime(b, state) - activityTime(a, state));
  return summarizeProjects(viewerId, ordered, false, state);
}

/** When a shared project last saw anything happen, for the list's order. */
function activityTime(project: ProjectSummaryRow, state: ListChatState): number {
  return (state.lastActivityByProject.get(project.id) ?? project.updatedAt).getTime();
}

/**
 * Persist the projects index's order.
 *
 * `orderedIds` is every project id the user owns, exactly once, in the display
 * order the drag just produced. An id that is missing, unknown or duplicated
 * is a stale view: refuse the whole write rather than half-apply an order the
 * client no longer holds.
 */
export async function reorderProjects(userId: string, orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) return;
  const projects = await prisma.coderProject.findMany({
    where: { userId },
    select: { id: true },
  });
  const ids = new Set(projects.map((project) => project.id));
  const unique = new Set(orderedIds);
  if (
    unique.size !== orderedIds.length ||
    unique.size !== ids.size ||
    !orderedIds.every((id) => ids.has(id))
  ) {
    throw new CoderProjectError("Expected every project id, exactly once", 400);
  }
  await prisma.$transaction(
    orderedIds.map((id, index) =>
      prisma.coderProject.update({ where: { id }, data: { order: index } }),
    ),
  );
}

/** A project and its chats, or null when the viewer neither owns nor is a member of it. */
export async function getProject(
  viewerId: string,
  projectId: string,
): Promise<CoderProjectDetail | null> {
  const access = await resolveProjectAccess(viewerId, projectId);
  if (!access) return null;

  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId: access.ownerId },
    select: {
      ...SETTINGS_SELECT,
      chats: {
        where: LIVE_CHAT_WHERE,
        orderBy: [{ lastActivityAt: "desc" }],
        select: CHAT_ROW_SELECT,
      },
    },
  });
  if (!project) return null;

  const [unread, participants, pinned] = await Promise.all([
    unreadSessionIds(viewerId, project.chats),
    participantsBySession(
      project.chats.map((chat) => ({ id: chat.id, userId: chat.userId })),
      viewerId,
    ),
    pinnedSessionIds(
      viewerId,
      project.chats.map((chat) => chat.id),
    ),
  ]);
  const chats = [...project.chats].sort(
    (a, b) =>
      Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
      b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
  );

  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    repoPath: project.repoPath,
    originUrl: project.originUrl,
    defaultBranch: project.defaultBranch,
    kind: normalizeProjectKind(project.kind),
    chatMode: normalizeChatMode(project.chatMode),
    envFiles: access.isOwner ? storedEnvFiles(project.envFiles) : [],
    setupScript: access.isOwner ? project.setupScript : null,
    toolConfig: access.isOwner ? sparseToolConfig(project.toolConfig) : {},
    triageEnabled: access.isOwner ? project.triageEnabled : false,
    triageModel: access.isOwner ? project.triageModel : null,
    triageTimeoutMinutes: access.isOwner
      ? project.triageTimeoutMinutes
      : MIN_TRIAGE_TIMEOUT_MINUTES,
    triageLabels: access.isOwner ? project.triageLabels : [],
    ownerId: access.ownerId,
    isOwner: access.isOwner,
    chats: chats.map((chat) =>
      mapChat(chat, {
        unread: unread.has(chat.id),
        pinned: pinned.has(chat.id),
        canManage: chat.userId === viewerId || chat.createdById === viewerId,
        participants: participants.get(chat.id) ?? [],
      }),
    ),
  };
}

/** One project's settings, without its chats. Null when it is not this user's. */
export async function getProjectSettings(
  userId: string,
  projectId: string,
): Promise<ProjectSettings | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: SETTINGS_SELECT,
  });
  return project
    ? {
        ...project,
        envFiles: storedEnvFiles(project.envFiles),
        toolConfig: sparseToolConfig(project.toolConfig),
        kind: normalizeProjectKind(project.kind),
        chatMode: normalizeChatMode(project.chatMode),
      }
    : null;
}

/** The project id when it belongs to `userId`, null otherwise. */
export async function ownedProjectId(userId: string, projectId: string): Promise<string | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: { id: true },
  });
  return project?.id ?? null;
}

/** A branch a repo could create, so a typo cannot become a checkout path. */
const BRANCH_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function cleanBranch(branch: string): string {
  const cleaned = branch.trim();
  if (
    !cleaned ||
    cleaned.length > 200 ||
    !BRANCH_NAME_PATTERN.test(cleaned) ||
    cleaned.includes("..") ||
    cleaned.endsWith("/")
  ) {
    throw new CoderProjectError(`"${branch}" is not a branch name`);
  }
  return cleaned;
}

/** The time limit of one triage reading, in minutes. */
function cleanTriageTimeout(value: number): number {
  if (
    !Number.isInteger(value) ||
    value < MIN_TRIAGE_TIMEOUT_MINUTES ||
    value > MAX_TRIAGE_TIMEOUT_MINUTES
  ) {
    throw new CoderProjectError(
      `The triage time limit is ${MIN_TRIAGE_TIMEOUT_MINUTES}-${MAX_TRIAGE_TIMEOUT_MINUTES} minutes`,
    );
  }
  return value;
}

/** How many labels auto-triage may be limited to, and how long each may be. */
const MAX_TRIAGE_LABELS = 20;
const MAX_TRIAGE_LABEL_LENGTH = 50;

/** The labels an issue must carry, trimmed and deduplicated by case. */
function cleanTriageLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    if (label.length > MAX_TRIAGE_LABEL_LENGTH) {
      throw new CoderProjectError(
        `A triage label is longer than ${MAX_TRIAGE_LABEL_LENGTH} characters`,
      );
    }
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(label);
  }
  if (cleaned.length > MAX_TRIAGE_LABELS) {
    throw new CoderProjectError(`At most ${MAX_TRIAGE_LABELS} triage labels`);
  }
  return cleaned;
}

/** The model an issue triage answers with, as a canonical `provider:model`. */
function cleanTriageModel(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new CoderProjectError("The triage model must be text");
  const parts = splitModelReference(value);
  if (!parts) throw new CoderProjectError('Use "provider:model" for the triage model');
  const reference = `${parts.provider}:${parts.name}`;
  if (reference.length > 200)
    throw new CoderProjectError("That triage model reference is too long");
  return reference;
}

export interface UpdateProjectInput {
  name?: string | undefined;
  defaultBranch?: string | undefined;
  envFiles?: EnvFile[] | undefined;
  setupScript?: string | null | undefined;
  toolConfig?: Record<string, boolean> | undefined;
  chatMode?: ChatMode | undefined;
  triageEnabled?: boolean | undefined;
  triageModel?: string | null | undefined;
  triageTimeoutMinutes?: number | undefined;
  triageLabels?: string[] | undefined;
}

/**
 * Write the project's env files into the checkouts that already exist.
 *
 * Only missing files are written: a file that is there may have been edited by
 * the agent working in that checkout, and its version is the newer one. The
 * excludes are updated for the repo either way, so a file added later still
 * leaves the checkout clean.
 */
async function applyEnvToWorktrees(
  userId: string,
  project: { id: string; repoPath: string; chatMode: ChatMode },
  envFiles: EnvFile[],
): Promise<void> {
  await excludeEnvFiles(userId, project.repoPath, envFiles);

  // The project's own checkout is the one chats run in when they share it.
  if (project.chatMode === "repo" && (await workspaceDirectoryExists(userId, project.repoPath))) {
    await writeEnvFiles(userId, project.repoPath, envFiles, { onlyMissing: true }).catch(
      (err: unknown) => {
        console.error(`Failed to write the env files into ${project.repoPath}:`, err);
      },
    );
  }

  const worktrees = await prisma.coderWorktree.findMany({
    where: {
      projectId: project.id,
      status: WORKTREE_STATUS_ACTIVE,
      project: { userId },
    },
    select: { path: true },
  });

  for (const worktree of worktrees) {
    if (!(await workspaceDirectoryExists(userId, worktree.path))) continue;
    try {
      await writeEnvFiles(userId, worktree.path, envFiles, { onlyMissing: true });
    } catch (err) {
      console.error(`Failed to write the env files into ${worktree.path}:`, err);
    }
  }
}

/**
 * Change a project's settings.
 *
 * The slug, the repo directory and the existing branches are what the paths
 * are built from, so a rename changes the label only: nothing on disk moves.
 */
export async function updateProject(
  userId: string,
  projectId: string,
  input: UpdateProjectInput,
): Promise<ProjectSettings> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: SETTINGS_SELECT,
  });
  if (!project) throw new CoderProjectError("Not found", 404);

  const name = input.name === undefined ? project.name : cleanName(input.name);
  const defaultBranch =
    input.defaultBranch === undefined ? project.defaultBranch : cleanBranch(input.defaultBranch);
  const envFiles =
    input.envFiles === undefined ? storedEnvFiles(project.envFiles) : parseEnvFiles(input.envFiles);
  const setupScript =
    input.setupScript === undefined ? project.setupScript : parseSetupScript(input.setupScript);
  const previousToolConfig = sparseToolConfig(project.toolConfig);
  const toolConfig =
    input.toolConfig === undefined ? previousToolConfig : sparseToolConfig(input.toolConfig);
  const previousMode = normalizeChatMode(project.chatMode);
  // A documents project has one folder its chats share, so the mode is not a
  // question its settings can answer.
  const chatMode: ChatMode =
    normalizeProjectKind(project.kind) === "docs"
      ? "repo"
      : input.chatMode === undefined
        ? previousMode
        : parseChatMode(input.chatMode);
  const triageEnabled =
    input.triageEnabled === undefined ? project.triageEnabled : input.triageEnabled;
  const triageModel =
    input.triageModel === undefined ? project.triageModel : cleanTriageModel(input.triageModel);
  const triageTimeoutMinutes =
    input.triageTimeoutMinutes === undefined
      ? project.triageTimeoutMinutes
      : cleanTriageTimeout(input.triageTimeoutMinutes);
  const triageLabels =
    input.triageLabels === undefined ? project.triageLabels : cleanTriageLabels(input.triageLabels);

  const updated = await prisma.coderProject.update({
    where: { id: project.id },
    data: {
      name,
      defaultBranch,
      envFiles: envFiles as unknown as Prisma.InputJsonValue,
      setupScript,
      toolConfig: toolConfig as unknown as Prisma.InputJsonValue,
      chatMode,
      triageEnabled,
      triageModel,
      triageTimeoutMinutes,
      triageLabels,
      // The shared checkout installed what the old script asked for.
      ...(setupScript !== project.setupScript || chatMode !== previousMode
        ? { repoSetupAt: null }
        : {}),
    },
    select: SETTINGS_SELECT,
  });

  // A save that carried files, or moved the chats into the shared checkout, has
  // something to hand the checkouts.
  if (input.envFiles !== undefined || chatMode !== previousMode) {
    await applyEnvToWorktrees(userId, { ...updated, chatMode }, envFiles);
  }
  // A pooled chat fixed its tools when it was built, so a changed category has
  // to rebuild the project's chats before their next turn.
  if (JSON.stringify(previousToolConfig) !== JSON.stringify(toolConfig)) {
    await syncProjectChatSessions(userId, project.id);
  }

  return {
    ...updated,
    envFiles: storedEnvFiles(updated.envFiles),
    toolConfig,
    kind: normalizeProjectKind(updated.kind),
    chatMode,
  };
}

/** Which projects hold a generating chat, from the set of active session ids.
 *
 * The fold only carries the latest few chats, so the row's spinner asks the
 * sessions themselves which projects they belong to.
 */
export async function generatingProjectIds(
  userId: string,
  generating: ReadonlySet<string>,
): Promise<Set<string>> {
  if (generating.size === 0) return new Set();
  const rows = await prisma.chatSession.findMany({
    where: { userId, id: { in: [...generating] }, origin: { not: TRIAGE_CHAT_ORIGIN } },
    select: { projectId: true },
  });
  return new Set(rows.map((row) => row.projectId).filter((id): id is string => id !== null));
}

/**
 * The active chats of the owners of shared projects, and which of those
 * projects hold one.
 *
 * A shared project's chats belong to its owner, so their spinner reads the
 * owner's Redis set. Each owner is asked once, however many projects they share.
 */
export async function sharedGenerating(
  projects: ReadonlyArray<Pick<CoderProjectSummary, "ownerId">>,
): Promise<{ generating: Set<string>; generatingProjects: Set<string> }> {
  const generating = new Set<string>();
  const generatingProjects = new Set<string>();

  const ownerIds = [
    ...new Set(projects.flatMap((project) => (project.ownerId ? [project.ownerId] : []))),
  ];
  const activeByOwner = new Map(
    await Promise.all(
      ownerIds.map(async (ownerId) => [ownerId, await getActiveSessions(ownerId)] as const),
    ),
  );

  for (const [ownerId, active] of activeByOwner) {
    for (const id of active) generating.add(id);
    if (active.size === 0) continue;
    for (const id of await generatingProjectIds(ownerId, active)) generatingProjects.add(id);
  }
  return { generating, generatingProjects };
}

/** A summary row as JSON, dates as ISO strings. */
export function serializeProject(
  project: CoderProjectSummary,
  generating: ReadonlySet<string>,
  generatingProjects: ReadonlySet<string> = new Set(),
) {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    repoPath: project.repoPath,
    defaultBranch: project.defaultBranch,
    kind: project.kind,
    chatMode: project.chatMode,
    isOwner: project.isOwner,
    ...(project.ownerName === undefined ? {} : { ownerName: project.ownerName }),
    worktreeCount: project.worktreeCount,
    chatCount: project.chatCount,
    unreadChatCount: project.unreadChatCount,
    isGenerating: generatingProjects.has(project.id),
    lastActivityAt: project.lastActivityAt?.toISOString() ?? null,
    chats: project.chats.map((chat) => serializeChat(chat, generating)),
  };
}

/**
 * The list response body, with which chats are generating right now.
 *
 * `generating` and `generatingProjects` cover every workspace the list shows:
 * the viewer's own, and each shared project's owner.
 */
export function serializeProjectList(
  projects: CoderProjectSummary[],
  generating: ReadonlySet<string>,
  generatingProjects: ReadonlySet<string> = new Set(),
  sharedProjects: CoderProjectSummary[] = [],
) {
  const serialize = (project: CoderProjectSummary) =>
    serializeProject(project, generating, generatingProjects);
  return {
    projects: projects.map(serialize),
    sharedProjects: sharedProjects.map(serialize),
  };
}

/** The create response body. */
export function serializeCreatedProject(project: CoderProject) {
  return {
    project: {
      id: project.id,
      name: project.name,
      slug: project.slug,
      repoPath: project.repoPath,
      defaultBranch: project.defaultBranch,
      kind: normalizeProjectKind(project.kind),
      chatMode: project.chatMode,
    },
  };
}

/** One chat row, with whether it is generating right now. */
function serializeChat(chat: CoderProjectChat, generating: ReadonlySet<string>) {
  return {
    id: chat.id,
    title: chat.title,
    lastActivityAt: chat.lastActivityAt.toISOString(),
    unread: chat.unread,
    pinned: chat.pinned,
    isGenerating: generating.has(chat.id),
    origin: chat.origin,
    deleting: chat.deleting,
    archiving: chat.archiving,
    deleteError: chat.deleteError,
    deleteErrorCode: chat.deleteErrorCode,
    archiveError: chat.archiveError,
    archiveErrorCode: chat.archiveErrorCode,
    participants: chat.participants,
    canManage: chat.canManage,
    worktree: chat.worktree,
    pullRequest: chat.pullRequest,
  };
}

/** The detail response body, with which chats are generating right now. */
export function serializeProjectDetail(
  project: CoderProjectDetail,
  generating: ReadonlySet<string>,
) {
  return {
    project: {
      id: project.id,
      name: project.name,
      slug: project.slug,
      repoPath: project.repoPath,
      defaultBranch: project.defaultBranch,
      originUrl: project.originUrl,
      envFiles: project.envFiles,
      setupScript: project.setupScript,
      toolConfig: project.toolConfig,
      kind: project.kind,
      chatMode: project.chatMode,
      isOwner: project.isOwner,
      triageEnabled: project.triageEnabled,
      triageModel: project.triageModel,
      triageTimeoutMinutes: project.triageTimeoutMinutes,
      triageLabels: project.triageLabels,
    },
    chats: project.chats.map((chat) => serializeChat(chat, generating)),
  };
}
