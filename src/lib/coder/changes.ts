/**
 * What the coder panel shows about a chat's worktree.
 *
 * The status, the line counts and the log are read from the same git the model
 * commits with, so the panel can never describe a tree the model does not see.
 * Everything is scoped to the chat's owner and resolves through the stored
 * worktree path, never through a path the client sends.
 */

import { prisma } from "@/lib/db";
import { checkoutOf, checkoutOwnerId } from "./checkout";
import { normalizeProjectKind } from "./project-kind";
import {
  readFileDiff,
  readLog,
  readNumstat,
  readRemotes,
  readStashCount,
  readStatus,
  readUnpushedShas,
  readWorktreeFile,
} from "./git";
import { isConflict, type GitStatus } from "./git-status";
import { workspaceDirectoryExists } from "./paths";
import type { CoderChange, CoderScript, CoderSessionStatus } from "./session-types";

export type { CoderChange, CoderCommit, CoderScript } from "./session-types";

/** How many commits the panel reads when the caller does not say. */
export const DEFAULT_COMMIT_LIMIT = 20;

/** The most one status read will carry, so a huge history cannot stall a poll. */
export const MAX_COMMIT_LIMIT = 200;

/** A chat's checkout and everything git says about it. */
export type CoderSessionState = CoderSessionStatus;

/** A chat whose worktree has not been built yet, or is gone. */
const NOT_READY: CoderSessionState = {
  deleting: false,
  worktree: null,
  project: null,
  branch: "",
  head: "",
  upstream: "",
  ahead: 0,
  behind: 0,
  changes: [],
  commits: [],
  commitsTruncated: false,
  remotes: [],
  stashes: 0,
  scripts: [],
};

/**
 * A chat and its worktree, scoped to the owner.
 *
 * Returns null for a chat that does not exist or belongs to someone else. the
 * route answers 404 without saying which.
 *
 * A subagent reads as the chat it works for: the checkout is that chat's, and
 * the row is what every panel and git action needs to reach it.
 */
export async function loadCoderSession(userId: string, sessionId: string) {
  const owner = await checkoutOwnerId(userId, sessionId);
  if (!owner) return null;

  return prisma.chatSession.findFirst({
    where: { id: owner, userId, projectId: { not: null } },
    select: {
      id: true,
      projectId: true,
      deletingAt: true,
      archivingAt: true,
      project: {
        select: {
          id: true,
          name: true,
          slug: true,
          repoPath: true,
          kind: true,
          chatMode: true,
          originUrl: true,
        },
      },
      coderWorktree: {
        select: { path: true, branch: true, baseSha: true, status: true },
      },
    },
  });
}

/** Reject a path that is not a plain repo-relative one. */
export function assertRepoRelativePath(path: string): string {
  const cleaned = path.trim();
  if (
    !cleaned ||
    cleaned.startsWith("/") ||
    cleaned.includes("\0") ||
    cleaned.split("/").some((segment) => segment === ".." || segment === "." || segment === "")
  ) {
    throw new Error(`Not a repo-relative path: ${path}`);
  }
  return cleaned;
}

/** The project row as the session state carries it. */
type SessionProject = NonNullable<CoderSessionState["project"]>;

/** The kind is a column, so every read narrows it before the client sees it. */
function sessionProject(
  project: { id: string; name: string; slug: string; kind: string; repoPath: string } | null,
): SessionProject | null {
  return project ? { ...project, kind: normalizeProjectKind(project.kind) } : null;
}

/**
 * The checkout's state, or an empty state when it does not exist yet.
 *
 * A git failure is not an empty state: a status that cannot be read is
 * surfaced, because a panel that silently shows "no changes" over a tree that
 * failed to read is worse than one that says it could not look.
 */
export async function loadSessionState(
  userId: string,
  sessionId: string,
  options: { commitLimit?: number } = {},
): Promise<CoderSessionState | null> {
  const session = await loadCoderSession(userId, sessionId);
  if (!session) return null;

  // A delete or archive takes the checkout away while the row is still here to
  // be read, so git has nothing to answer for a chat that is on its way out.
  if (session.deletingAt || session.archivingAt)
    return { ...NOT_READY, project: sessionProject(session.project), deleting: true };

  const checkout = checkoutOf(session);
  if (!checkout) return { ...NOT_READY, project: sessionProject(session.project) };

  // A checkout removed by hand or by a sweep this panel has not seen yet is an
  // empty panel: the next message builds the worktree again.
  if (!(await workspaceDirectoryExists(userId, checkout.path))) {
    return { ...NOT_READY, project: sessionProject(session.project) };
  }

  const dir = checkout.path;
  const limit = Math.min(
    Math.max(options.commitLimit ?? DEFAULT_COMMIT_LIMIT, 1),
    MAX_COMMIT_LIMIT,
  );
  const [status, numstat, log, remotes, stashes, packageJson, makefile, pyproject, composerJson] =
    await Promise.all([
      readStatus(userId, dir),
      readNumstat(userId, dir),
      // One extra, so the panel can say whether there is more history.
      readLog(userId, dir, limit + 1),
      readRemotes(userId, dir),
      readStashCount(userId, dir),
      readWorktreeFile(userId, dir, "package.json"),
      readWorktreeFile(userId, dir, "Makefile"),
      readWorktreeFile(userId, dir, "pyproject.toml"),
      readWorktreeFile(userId, dir, "composer.json"),
    ]);

  const sampled = log.slice(0, limit);
  const unpushed = status.upstream
    ? await readUnpushedShas(userId, dir, status.upstream).catch((err: unknown) => {
        // A missing or stale upstream ref costs the badge, not the panel.
        console.error(`Failed to read unpushed commits for ${dir}:`, err);
        return null;
      })
    : null;

  return {
    deleting: false,
    // The branch git reports is the live one: a shared checkout can have been
    // switched by hand since the chat opened.
    worktree: { ...checkout, branch: status.branch || checkout.branch },
    // `kind` and `repoPath` are what the chat page picks its panel by.
    project: sessionProject(session.project),
    branch: status.branch || checkout.branch,
    head: status.head,
    upstream: status.upstream,
    ahead: status.ahead,
    behind: status.behind,
    changes: mergeChanges(status, numstat),
    commits: sampled.map((commit) => ({
      ...commit,
      pushed: unpushed === null ? null : !unpushed.has(commit.sha),
    })),
    commitsTruncated: log.length > limit,
    remotes,
    stashes,
    scripts: [
      ...parsePackageScripts(packageJson),
      ...parseMakefile(makefile),
      ...parsePyproject(pyproject),
      ...parseComposer(composerJson),
    ],
  };
}

/** Status entries with the line counts git reports for the same paths. */
function mergeChanges(status: GitStatus, numstat: Awaited<ReturnType<typeof readNumstat>>) {
  const counts = new Map(numstat.map((entry) => [entry.path, entry]));
  return status.files.map((file): CoderChange => {
    const count = counts.get(file.path);
    return {
      path: file.path,
      originalPath: file.originalPath,
      added: count?.added ?? null,
      deleted: count?.deleted ?? null,
      staged: file.index !== " " && file.index !== "?",
      unstaged: file.worktree !== " " && file.worktree !== "?",
      untracked: file.index === "?" || file.worktree === "?",
      conflicted: isConflict(file.index, file.worktree),
    };
  });
}

/** The unified diff for one path in a chat's checkout. */
export async function loadSessionDiff(
  userId: string,
  sessionId: string,
  options: { path: string; staged?: boolean },
): Promise<string | null> {
  const session = await loadCoderSession(userId, sessionId);
  const checkout = session ? checkoutOf(session) : null;
  if (!checkout) return null;

  const files = await readStatus(userId, checkout.path);
  const entry = files.files.find((file) => file.path === options.path);
  const untracked = entry ? entry.index === "?" || entry.worktree === "?" : false;

  return readFileDiff(userId, {
    dir: checkout.path,
    path: assertRepoRelativePath(options.path),
    staged: options.staged === true,
    untracked,
  });
}

/** Scripts whose names start a dev environment, not lint or format. */
const DEV_SCRIPT_NAME = /^(dev|start|preview|serve|watch)(:|$)/i;

/** As `DEV_SCRIPT_NAME`, plus the `run` scripts make and poetry projects use. */
const DEV_OR_RUN_SCRIPT_NAME = /^(dev|start|preview|serve|watch|run)(:|$)/i;

/** A JSON manifest's contents, or null when it is absent or does not parse. */
function parseManifest(raw: string | null, label: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch (err) {
    console.error(`Ignoring an unreadable ${label}:`, err);
    return null;
  }
}

/** The manifest's scripts a panel button can launch. */
function manifestScripts(
  manifest: Record<string, unknown> | null,
  relevant: RegExp,
  runner: string,
): CoderScript[] {
  const scripts = (manifest?.scripts ?? {}) as Record<string, unknown>;
  return Object.entries(scripts)
    .filter(([name]) => relevant.test(name))
    .map(([name, command]) => ({
      name,
      command: String(command ?? ""),
      runCommand: `${runner} run ${name}`,
    }));
}

/** Extract the scripts worth offering from a package.json's contents. */
function parsePackageScripts(raw: string | null): CoderScript[] {
  const manifest = parseManifest(raw, "package.json");
  if (!manifest) return [];
  return manifestScripts(manifest, DEV_SCRIPT_NAME, packageRunner(manifest.packageManager));
}

/** The package managers a `packageManager` field may name. */
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/**
 * The command a script runs under: the project's own package manager, as its
 * `packageManager` field names it (`pnpm@12.18.0` → `pnpm`).
 *
 * A project that names none gets npm, which every checkout with a package.json
 * can run, rather than a guess from a lockfile.
 */
function packageRunner(declared: unknown): string {
  if (typeof declared !== "string") return "npm";
  const name = (declared.split("@")[0] ?? "").trim().toLowerCase();
  return PACKAGE_RUNNERS.has(name) ? name : "npm";
}

/** Makefile targets that look like dev servers. */
function parseMakefile(raw: string | null): CoderScript[] {
  if (!raw) return [];
  const scripts: CoderScript[] = [];
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*:/);
    if (!match) continue;
    const name = match[1] as string;
    if (name.startsWith(".")) continue;
    if (!DEV_OR_RUN_SCRIPT_NAME.test(name)) continue;
    scripts.push({ name, command: "make target", runCommand: `make ${name}` });
  }
  return scripts;
}

/** Poetry/poe scripts from pyproject.toml. */
function parsePyproject(raw: string | null): CoderScript[] {
  if (!raw) return [];
  const scripts: CoderScript[] = [];
  // crude: look for [tool.poetry.scripts] or [tool.poe.tasks] sections
  let inSection = false;
  for (const line of raw.split("\n")) {
    if (/^\[tool\.(poetry\.scripts|poe\.tasks)\]/.test(line.trim())) {
      inSection = true;
      continue;
    }
    if (/^\[/.test(line.trim())) {
      inSection = false;
      continue;
    }
    if (!inSection) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*=/);
    if (!match) continue;
    const name = match[1] as string;
    if (!DEV_OR_RUN_SCRIPT_NAME.test(name)) continue;
    scripts.push({ name, command: "python task", runCommand: `poetry run ${name}` });
  }
  return scripts;
}

/** Composer scripts from composer.json. */
function parseComposer(raw: string | null): CoderScript[] {
  return manifestScripts(parseManifest(raw, "composer.json"), DEV_OR_RUN_SCRIPT_NAME, "composer");
}
