/**
 * A project's GitHub issues and pull requests, and where their triage stands.
 *
 * Every query carries the owner, and every reading goes through a project row
 * this user owns. Auto-triage starts a reading for open issues that have none
 * for their current text, a few at a time, so a rail poll cannot start a burst
 * of model calls.
 */

import { prisma } from "@/lib/db";
import {
  getRepoThread,
  GithubRepoError,
  listRepoThreads,
  type ThreadStateFilter,
} from "@/lib/github";
import type { ThreadKind } from "./issue-path";
import { startTriage } from "./issue-triage";
import { matchesTriageLabels, triageNeeded, triageStateFromRow } from "./issue-triage-rules";
import type {
  IssueTriageState,
  PinnedThread,
  ProjectIssueSettings,
  ProjectIssuesList,
  ProjectThreadView,
  RepoThreadDetail,
  RepoThreadSummary,
} from "./issue-types";
import { CoderProjectError } from "./project-error";
import { isDocumentsProject } from "./project-kind";
import { githubRepoFromRemote, type GithubRepoRef } from "./remote-url";
import { newId } from "@/lib/ids";

/** Issues one list read starts triaging at most. */
const MAX_AUTO_TRIAGES = 3;

const PROJECT_SELECT = {
  id: true,
  kind: true,
  originUrl: true,
  triageEnabled: true,
  triageModel: true,
  triageTimeoutMinutes: true,
  triageLabels: true,
} as const;

const TRIAGE_ROW_SELECT = {
  kind: true,
  number: true,
  status: true,
  result: true,
  error: true,
  model: true,
  sourceUpdatedAt: true,
  updatedAt: true,
} as const;

type TriageRow = {
  kind: string;
  number: number;
  status: string;
  result: unknown;
  error: string | null;
  model: string | null;
  sourceUpdatedAt: Date;
  updatedAt: Date;
};

function triageKey(kind: string, number: number): string {
  return `${kind}:${number}`;
}

function settingsOf(project: {
  triageEnabled: boolean;
  triageModel: string | null;
  triageLabels: string[];
}): ProjectIssueSettings {
  return {
    triageEnabled: project.triageEnabled,
    triageModel: project.triageModel,
    triageLabels: project.triageLabels,
  };
}

/** Whether an issue is one auto-triage should read now. */
function autoTriageDue(
  project: { triageTimeoutMinutes: number },
  triage: ProjectIssueSettings,
  thread: RepoThreadSummary,
  row: TriageRow | null | undefined,
  options: { openOnly?: boolean } = {},
): boolean {
  return (
    thread.kind === "issue" &&
    (!options.openOnly || thread.state === "open") &&
    triage.triageEnabled &&
    matchesTriageLabels(thread.labels, triage.triageLabels) &&
    triageNeeded(row, thread.updatedAt, project.triageTimeoutMinutes * 60_000)
  );
}

function repoOf(project: { kind: string; originUrl: string | null }): GithubRepoRef | null {
  if (isDocumentsProject(project.kind)) return null;
  return githubRepoFromRemote(project.originUrl);
}

function pinnedOf(row: { kind: string; number: number; title: string }): PinnedThread {
  return { kind: row.kind === "pr" ? "pr" : "issue", number: row.number, title: row.title };
}

/** The threads this user pinned to a project, newest pin first. */
async function readPins(userId: string, projectId: string): Promise<PinnedThread[]> {
  const rows = await prisma.coderPinnedThread.findMany({
    where: { projectId, project: { userId } },
    orderBy: { createdAt: "desc" },
    select: { kind: true, number: true, title: true },
  });
  return rows.map(pinnedOf);
}

async function readTriageRows(
  userId: string,
  projectId: string,
  threads: { kind: string; number: number }[],
) {
  const issues = threads.filter((thread) => thread.kind === "issue").map((thread) => thread.number);
  const pulls = threads.filter((thread) => thread.kind === "pr").map((thread) => thread.number);
  if (issues.length === 0 && pulls.length === 0) return [];
  const scopes = [
    ...(issues.length > 0 ? [{ kind: "issue", number: { in: issues } }] : []),
    ...(pulls.length > 0 ? [{ kind: "pr", number: { in: pulls } }] : []),
  ];
  return prisma.coderIssueTriage.findMany({
    where: { projectId, project: { userId }, OR: scopes },
    select: TRIAGE_ROW_SELECT,
  });
}

/**
 * A project's issues and pull requests, each with its triage.
 *
 * Returns null when the project is not this user's. A project without a public
 * GitHub remote answers with no repo and no threads.
 */
export async function loadProjectIssues(
  userId: string,
  projectId: string,
  options: { state?: ThreadStateFilter; refresh?: boolean } = {},
): Promise<ProjectIssuesList | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: PROJECT_SELECT,
  });
  if (!project) return null;

  const triage = settingsOf(project);
  const pins = await readPins(userId, project.id);
  const repo = repoOf(project);
  if (!repo) return { repo: null, threads: [], pins, triage, error: null };

  let list;
  try {
    list = await listRepoThreads(userId, repo, options);
  } catch (err) {
    if (err instanceof GithubRepoError) {
      return { repo, threads: [], pins, triage, error: err.message };
    }
    throw err;
  }

  const all: RepoThreadSummary[] = [...list.issues, ...list.pullRequests];
  const rows = await readTriageRows(userId, project.id, all);
  const timeoutMs = project.triageTimeoutMinutes * 60_000;
  const states = new Map<string, IssueTriageState>(
    rows.map((row) => [triageKey(row.kind, row.number), triageStateFromRow(row, timeoutMs)]),
  );
  const rowFor = new Map<string, TriageRow>(
    rows.map((row) => [triageKey(row.kind, row.number), row]),
  );

  if (triage.triageEnabled) {
    const due = list.issues
      .filter((issue) =>
        autoTriageDue(project, triage, issue, rowFor.get(triageKey("issue", issue.number)), {
          openOnly: true,
        }),
      )
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_AUTO_TRIAGES);

    for (const issue of due) {
      try {
        if (await startTriage(userId, project, issue)) {
          states.set(triageKey("issue", issue.number), {
            status: "pending",
            result: null,
            error: null,
            model: project.triageModel,
            sourceUpdatedAt: issue.updatedAt,
          });
        }
      } catch (err) {
        console.error(`Failed to queue the triage of issue #${issue.number} (${project.id}):`, err);
      }
    }
  }

  return {
    repo,
    // The rail lists titles; the bodies stay here for the triage.
    threads: all.map((thread) => ({
      ...thread,
      body: "",
      triage: states.get(triageKey(thread.kind, thread.number)) ?? null,
    })),
    pins,
    triage,
    error: null,
  };
}

/**
 * One issue or pull request with its comments.
 *
 * Null when the project is not this user's. `refresh` skips the reading cache.
 */
export async function loadProjectThread(
  userId: string,
  projectId: string,
  kind: ThreadKind,
  number: number,
  options: { refresh?: boolean } = {},
): Promise<ProjectThreadView | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: PROJECT_SELECT,
  });
  if (!project) return null;

  const triageSettings = settingsOf(project);
  const repo = repoOf(project);
  if (!repo) {
    return { repo: null, thread: null, triage: null, triageSettings, error: null };
  }

  let thread: RepoThreadDetail;
  try {
    thread = await getRepoThread(userId, repo, kind, number, options);
  } catch (err) {
    if (err instanceof GithubRepoError) {
      return { repo, thread: null, triage: null, triageSettings, error: err.message };
    }
    throw err;
  }

  const row = await prisma.coderIssueTriage.findFirst({
    where: { projectId: project.id, project: { userId }, kind, number },
    select: TRIAGE_ROW_SELECT,
  });
  const timeoutMs = project.triageTimeoutMinutes * 60_000;
  let triage = row ? triageStateFromRow(row, timeoutMs) : null;

  if (autoTriageDue(project, triageSettings, thread, row)) {
    try {
      if (await startTriage(userId, project, thread)) {
        triage = {
          status: "pending",
          result: null,
          error: null,
          model: project.triageModel,
          sourceUpdatedAt: thread.updatedAt,
        };
      }
    } catch (err) {
      console.error(`Failed to queue the triage of issue #${number} (${project.id}):`, err);
    }
  }

  return { repo, thread, triage, triageSettings, error: null };
}

/**
 * Pin an issue or pull request to a project's rail, or take the pin away.
 *
 * Null when the project is not this user's; throws `GithubRepoError` when a
 * pinned thread cannot be read from the project's repository.
 */
export async function setProjectThreadPin(
  userId: string,
  projectId: string,
  kind: ThreadKind,
  number: number,
  pinned: boolean,
): Promise<PinnedThread[] | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: { id: true, kind: true, originUrl: true },
  });
  if (!project) return null;

  if (pinned) {
    const repo = repoOf(project);
    if (!repo) throw new GithubRepoError("This project has no public GitHub repository.", 404);
    const thread = await getRepoThread(userId, repo, kind, number);
    await prisma.coderPinnedThread.upsert({
      where: {
        projectId_kind_number: { projectId, kind, number },
        project: { userId },
      },
      create: { id: newId(), projectId, kind, number, title: thread.title },
      update: { title: thread.title },
    });
  } else {
    await prisma.coderPinnedThread.deleteMany({
      where: { projectId, kind, number, project: { userId } },
    });
  }
  return readPins(userId, projectId);
}

/**
 * Read one thread now, whatever its triage was, on the user's ask.
 *
 * Null when the project is not this user's; throws `CoderProjectError` for a
 * pull request, and `GithubRepoError` when the project has no GitHub repository
 * or the thread cannot be read.
 */
export async function triageProjectThread(
  userId: string,
  projectId: string,
  kind: ThreadKind,
  number: number,
): Promise<{ started: boolean } | null> {
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId },
    select: PROJECT_SELECT,
  });
  if (!project) return null;
  if (kind !== "issue") throw new CoderProjectError("Pull requests are not triaged.", 400);

  const repo = repoOf(project);
  if (!repo) throw new GithubRepoError("This project has no public GitHub repository.", 404);

  const thread = await getRepoThread(userId, repo, kind, number);
  return { started: await startTriage(userId, project, thread) };
}
