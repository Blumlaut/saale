/**
 * What a code project is doing, with no chat open.
 *
 * The project page answers for the whole project: where its checkout stands,
 * which of its chats have a pull request, what the last commits were, and which
 * chats are serving a port. Every number comes from git, the row `gh` last
 * answered on, or the sandbox's process list; nothing is guessed from what a
 * chat panel happens to have loaded.
 */

import { prisma } from "@/lib/db";
import { LIVE_CHAT_WHERE } from "@/lib/chat/subagents";
import { isConfigured, listPorts, type SandboxPort } from "@/lib/sandbox/client";
import { userIdentity } from "@/lib/sandbox/identity";
import { previewConfig } from "@/lib/preview/url";
import { isWithinRoot } from "@/lib/files/paths";
import { readLog, readStatus } from "./git";
import { previewUrlOrNull } from "./ports";
import { resolveCoderPath, workspaceDirectoryExists } from "./paths";
import { WORKTREE_ACTIVE } from "./worktree-status";

/** How much history the page shows before it sends the user to a chat. */
export const PROJECT_COMMIT_LIMIT = 5;

/** How many pull requests the page lists before the rest live in their chats. */
const PROJECT_PULL_REQUEST_LIMIT = 5;

/** A port, and the chat whose checkout is serving it. */
export interface ProjectPort {
  port: number;
  /** Null when previews are off, or the port only binds loopback. */
  url: string | null;
  command: string | null;
  /** Null for a process that runs in the project's own checkout. */
  chatId: string | null;
  chatTitle: string | null;
}

/** A pull request one of the project's branches is on. */
export interface ProjectPullRequest {
  sessionId: string;
  title: string;
  number: number;
  /** "OPEN" | "MERGED" | "CLOSED". */
  state: string;
  draft: boolean;
  url: string;
  checkedAt: string | null;
}

export interface ProjectState {
  /** Null when the project has no checkout on disk yet. */
  checkout: {
    branch: string;
    upstream: string;
    ahead: number;
    behind: number;
    changes: number;
  } | null;
  commits: { sha: string; shortSha: string; subject: string; author: string; date: string }[];
  pullRequests: ProjectPullRequest[];
  ports: ProjectPort[];
  setup: { script: string | null; ranAt: string | null };
}

/**
 * The port list, attributed to the chat that owns each checkout.
 *
 * A port is a chat's when the process runs inside that chat's worktree. The
 * project's own checkout is nobody's chat, so it is reported without one. Both
 * roots are absolute, because that is what the sandbox reports a process's
 * directory as.
 */
export function attributePorts(
  ports: SandboxPort[],
  checkouts: { chatId: string; chatTitle: string; path: string }[],
  identity: string,
  projectRoot: string,
): ProjectPort[] {
  const { domain } = previewConfig();

  return ports.flatMap((entry) => {
    const owner = checkouts.find((checkout) => isWithinRoot(checkout.path, entry.cwd ?? ""));
    // A process outside the project's directory is some other project's.
    if (!owner && !isWithinRoot(projectRoot, entry.cwd ?? "")) return [];
    return [
      {
        port: entry.port,
        url: domain && !entry.loopback ? previewUrlOrNull(identity, entry.port) : null,
        command: entry.command,
        chatId: owner?.chatId ?? null,
        chatTitle: owner?.chatTitle ?? null,
      },
    ];
  });
}

/**
 * The project's state, or null when it is not this user's project.
 *
 * A checkout that is not on disk is not an error: the project may have been
 * created a moment ago, and the first chat builds the tree.
 */
export async function loadProjectState(
  userId: string,
  projectId: string,
  options: { commitLimit?: number } = {},
): Promise<ProjectState | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: {
      repoPath: true,
      setupScript: true,
      repoSetupAt: true,
      chats: {
        where: LIVE_CHAT_WHERE,
        select: {
          id: true,
          title: true,
          prNumber: true,
          prState: true,
          prDraft: true,
          prUrl: true,
          prCheckedAt: true,
          coderWorktree: { select: { path: true, status: true } },
        },
      },
    },
  });
  if (!project) return null;

  const commitLimit = options.commitLimit ?? PROJECT_COMMIT_LIMIT;
  const exists = await workspaceDirectoryExists(userId, project.repoPath);
  const [status, log] = exists
    ? await Promise.all([
        readStatus(userId, project.repoPath),
        readLog(userId, project.repoPath, commitLimit),
      ])
    : [null, []];

  const checkouts = project.chats.flatMap((chat) =>
    chat.coderWorktree?.status === WORKTREE_ACTIVE
      ? [
          {
            chatId: chat.id,
            chatTitle: chat.title,
            path: resolveCoderPath(userId, chat.coderWorktree.path),
          },
        ]
      : [],
  );
  const projectRoot = resolveCoderPath(userId, project.repoPath);

  let ports: ProjectPort[] = [];
  if (isConfigured()) {
    try {
      const identity = userIdentity(userId);
      // A port in a chat's worktree is that chat's; one in the project's own
      // checkout belongs to the project, which is what a shared mode gives.
      ports = attributePorts(await listPorts(identity), checkouts, identity, projectRoot);
    } catch (err) {
      // No sandbox is a missing ports list, not a page that fails to load.
      console.error(`Failed to read the ports of ${project.repoPath}:`, err);
    }
  }

  const pullRequests = project.chats
    .flatMap((chat) =>
      chat.prNumber !== null && chat.prUrl
        ? [
            {
              sessionId: chat.id,
              title: chat.title,
              number: chat.prNumber,
              state: chat.prState ?? "OPEN",
              draft: chat.prDraft === true,
              url: chat.prUrl,
              checkedAt: chat.prCheckedAt?.toISOString() ?? null,
            },
          ]
        : [],
    )
    .sort((a, b) => (b.checkedAt ?? "").localeCompare(a.checkedAt ?? ""))
    .slice(0, PROJECT_PULL_REQUEST_LIMIT);

  return {
    checkout: status
      ? {
          branch: status.branch,
          upstream: status.upstream,
          ahead: status.ahead,
          behind: status.behind,
          changes: status.files.length,
        }
      : null,
    commits: log.map((commit) => ({
      sha: commit.sha,
      shortSha: commit.shortSha,
      subject: commit.subject,
      author: commit.author,
      date: commit.date,
    })),
    pullRequests,
    ports,
    setup: {
      script: project.setupScript,
      ranAt: project.repoSetupAt?.toISOString() ?? null,
    },
  };
}
