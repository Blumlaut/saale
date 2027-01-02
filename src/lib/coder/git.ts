/**
 * Git, run inside the user's container.
 *
 * Every command goes through the sandbox service, so the repo, its objects and
 * its worktrees all belong to the sandbox account, and the app never runs git
 * against its own filesystem. Paths are workspace-relative and resolved through
 * `resolveCoderPath` before they reach a shell.
 *
 * `GIT_TERMINAL_PROMPT=0` because there is no terminal to answer a credential
 * prompt: without it a clone to a private repo hangs until the timeout instead
 * of failing with "could not read Username". `GIT_OPTIONAL_LOCKS=0` because the
 * panel refreshes status while the user and the agent write, and a refresh that
 * takes `.git/index.lock` would make their next commit fail.
 */

import { exec as sandboxExec } from "@/lib/sandbox/client";
import { resolveGithubCommandEnv } from "@/lib/github";
import { resolveSandboxEnv } from "@/lib/sandbox/env";
import { userIdentity } from "@/lib/sandbox/identity";
import {
  parseBranches,
  parseDiffTreeNameStatus,
  parseLog,
  parseNumstat,
  parsePorcelainZ,
  parseRemotes,
  parseStatusHeader,
  parseSymrefHead,
  parseWorktreeList,
  type CommitDiffFile,
  type GitBranchEntry,
  type GitCommit,
  type GitNumstat,
  type GitRemote,
  type GitStatus,
  type GitWorktreeEntry,
} from "./git-status";
import { coderPathRelativeTo, resolveCoderPath } from "./paths";

/** Variables every git command runs with. */
export const GIT_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_PAGER: "cat",
  LC_ALL: "C",
};

/** A clone is the only git command that may legitimately take minutes. */
export const CLONE_TIMEOUT_SECONDS = 600;

/**
 * Local commands walk the tree or the history: a status lists every untracked
 * file, `add` and `stash` hash them, and a log walks every branch. How long
 * that takes scales with the checkout, so a short cap fails large repos
 * outright instead of waiting for them.
 */
const GIT_TIMEOUT_SECONDS = 300;

/** A worktree checkouts a lot of files, so it gets longer than a status. */
const WORKTREE_TIMEOUT_SECONDS = 300;

/**
 * Taking a checkout away deletes whatever was installed in it: a fresh
 * node_modules of a few hundred thousand files is minutes on a busy container.
 * The delete runs in the background, so nobody is waiting on this budget.
 */
export const REMOVE_TIMEOUT_SECONDS = 600;

/** Longest error message kept from git's stderr. */
const MAX_ERROR_LENGTH = 2000;

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** git exited non-zero. `message` is the stderr the user should see. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly result: GitResult,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/** Quote one argument for `sh -c`, which is what the service runs. */
export function shellQuote(argument: string): string {
  if (/^[A-Za-z0-9_./:=@%+-]+$/.test(argument)) return argument;
  return `'${argument.replace(/'/g, `'\\''`)}'`;
}

export interface RunGitOptions {
  /** Workspace-relative directory to run in. */
  cwd: string;
  args: readonly string[];
  /** Extra variables for this command (a user's `GH_TOKEN`, for `gh`). */
  env?: Record<string, string> | undefined;
  timeoutSeconds?: number | undefined;
  /** Return the result instead of throwing on a non-zero exit. */
  allowFailure?: boolean | undefined;
}

/** Run one command in the user's container, collecting its output. */
export async function runInWorkspace(
  userId: string,
  options: {
    /** Workspace-relative directory to run in. */
    cwd: string;
    command: string;
    env?: Record<string, string> | undefined;
    timeoutSeconds?: number | undefined;
  },
): Promise<GitResult> {
  const timeoutSeconds = options.timeoutSeconds ?? GIT_TIMEOUT_SECONDS;
  let stdout = "";
  let stderr = "";
  let exitCode = 1;

  for await (const event of sandboxExec({
    identity: userIdentity(userId),
    command: options.command,
    cwd: resolveCoderPath(userId, options.cwd),
    env: { ...GIT_ENV, ...(options.env ?? {}) },
    timeoutSeconds,
  })) {
    if (event.type === "chunk") {
      if (event.stream === "stdout") stdout += event.data.toString("utf8");
      else stderr += event.data.toString("utf8");
    } else if (event.type === "exit") {
      if (event.timedOut) {
        return {
          stdout,
          stderr: `${stderr}${stderr ? "\n" : ""}timed out after ${timeoutSeconds}s`,
          exitCode: 1,
        };
      }
      exitCode = event.exitCode;
    }
  }

  return { stdout, stderr, exitCode };
}

function failureMessage(result: GitResult): string {
  return (result.stderr.trim() || result.stdout.trim() || `git exited ${result.exitCode}`).slice(
    0,
    MAX_ERROR_LENGTH,
  );
}

/** Run one git command in the user's container. */
export async function runGit(userId: string, options: RunGitOptions): Promise<GitResult> {
  const result = await runInWorkspace(userId, {
    cwd: options.cwd,
    command: ["git", "--no-pager", ...options.args].map(shellQuote).join(" "),
    env: options.env,
    timeoutSeconds: options.timeoutSeconds,
  });
  if (result.exitCode !== 0 && !options.allowFailure) {
    throw new GitError(failureMessage(result), options.args, result);
  }
  return result;
}

/** `git init`, with the branch the project tracks. */
export async function initRepo(
  userId: string,
  options: { dir: string; defaultBranch: string },
): Promise<void> {
  await runGit(userId, { cwd: options.dir, args: ["init", "-b", options.defaultBranch] });
}

/**
 * Clone into a directory that does not exist yet.
 *
 * A `GH_TOKEN` among the user's sandbox variables sends the clone through `gh`,
 * so a private repo clones without the token reaching a config file. Without
 * one, plain `git clone` reaches a public repo and fails fast on a private one.
 */
export async function cloneRepo(
  userId: string,
  options: { dir: string; url: string },
): Promise<void> {
  const env: Record<string, string> = {
    ...(await resolveSandboxEnv(userId).catch((err: unknown) => {
      console.error(`Failed to load sandbox variables for cloning ${options.url}:`, err);
      return {};
    })),
    // The app's token wins while it is the source; otherwise this is empty and
    // the user's own variable keeps working as it always did.
    ...(await resolveGithubCommandEnv(userId).catch((err: unknown) => {
      console.error(`Failed to resolve the GitHub credential for cloning ${options.url}:`, err);
      return {};
    })),
  };
  const authorized = Boolean(env.GH_TOKEN);

  // `git clone` takes `--` before the URL so a URL starting with a dash is
  // read as a remote; `gh repo clone` has no such separator.
  const args = authorized
    ? ["gh", "repo", "clone", options.url, options.dir]
    : ["git", "clone", "--", options.url, options.dir];
  const result = await runInWorkspace(userId, {
    cwd: ".",
    command: args.map(shellQuote).join(" "),
    env: authorized ? env : undefined,
    timeoutSeconds: CLONE_TIMEOUT_SECONDS,
  });

  if (result.exitCode !== 0) throw new GitError(failureMessage(result), args, result);
}

/** A fetch talks to a remote and pulls whatever the history gained, so it gets the removal budget. */
const FETCH_TIMEOUT_SECONDS = 600;

/** A one-line question to a remote, asked while someone waits on a form. */
const PROBE_TIMEOUT_SECONDS = 10;

/**
 * The branch a remote would check out by default, for the setup flow.
 *
 * Asked before the project exists, so it cannot come from a clone. A remote
 * that does not answer is not an error here: the form keeps the repo's own
 * branch as the answer and the clone is where it is found out.
 */
export async function remoteDefaultBranch(userId: string, url: string): Promise<string | null> {
  const env: Record<string, string> = {
    ...(await resolveSandboxEnv(userId).catch((err: unknown) => {
      console.error(`Failed to load sandbox variables for probing ${url}:`, err);
      return {};
    })),
    ...(await resolveGithubCommandEnv(userId).catch((err: unknown) => {
      console.error(`Failed to resolve the GitHub credential for probing ${url}:`, err);
      return {};
    })),
  };
  // `gh` is the only thing here that can reach a private repo with a token.
  const authorized = Boolean(env.GH_TOKEN);
  const args = authorized
    ? ["gh", "repo", "view", url, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"]
    : ["git", "ls-remote", "--symref", "--", url, "HEAD"];

  const result = await runInWorkspace(userId, {
    cwd: ".",
    command: args.map(shellQuote).join(" "),
    env: authorized ? env : undefined,
    timeoutSeconds: PROBE_TIMEOUT_SECONDS,
  }).catch((err: unknown) => {
    console.error(`Failed to ask ${url} for its default branch:`, err);
    return null;
  });
  if (!result) return null;
  if (result.exitCode !== 0) {
    console.warn(`[coder] could not read the default branch of ${url}: ${failureMessage(result)}`);
    return null;
  }

  const branch = authorized ? result.stdout.trim() : parseSymrefHead(result.stdout);
  return branch || null;
}

/**
 * Update the repo's remote-tracking refs, when it has a remote.
 *
 * A failure is reported and swallowed: a stale local copy still works, and an
 * unreachable remote must not stop a chat from starting.
 */
export async function fetchOrigin(userId: string, repoDir: string): Promise<void> {
  const remote = await runGit(userId, {
    cwd: repoDir,
    args: ["remote", "get-url", "origin"],
    allowFailure: true,
  });
  if (remote.exitCode !== 0) return;

  const result = await runGit(userId, {
    cwd: repoDir,
    args: ["fetch", "--prune", "--quiet", "origin"],
    allowFailure: true,
    timeoutSeconds: FETCH_TIMEOUT_SECONDS,
  });
  if (result.exitCode !== 0) {
    console.warn(`[coder] could not fetch ${repoDir}: ${failureMessage(result)}`);
  }
}

/**
 * The ref a new worktree starts from.
 *
 * The fetched remote tip is the point: branching off the local branch would
 * start every chat from whatever the clone had the day it was made.
 */
export async function worktreeBaseRef(
  userId: string,
  options: { repoDir: string; defaultBranch: string },
): Promise<string> {
  const remoteRef = `origin/${options.defaultBranch}`;
  const result = await runGit(userId, {
    cwd: options.repoDir,
    args: ["rev-parse", "--verify", "--quiet", remoteRef],
    allowFailure: true,
  });
  return result.exitCode === 0 ? remoteRef : options.defaultBranch;
}

/** The commit a ref points at, or "" when it does not resolve. */
export async function refSha(userId: string, dir: string, ref: string): Promise<string> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["rev-parse", "--verify", "--quiet", ref],
    allowFailure: true,
  });
  return result.exitCode === 0 ? result.stdout.trim() : "";
}

/** Whether a directory is the top of a git work tree. */
export async function isGitRepo(userId: string, dir: string): Promise<boolean> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["rev-parse", "--show-toplevel"],
    allowFailure: true,
  });
  return result.exitCode === 0;
}

/** The repo's HEAD commit, "" for a repo with no commits. */
export async function headSha(userId: string, dir: string): Promise<string> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["rev-parse", "--verify", "--quiet", "HEAD"],
    allowFailure: true,
  });
  return result.exitCode === 0 ? result.stdout.trim() : "";
}

/**
 * The branch a checkout is on, which costs one question of git.
 *
 * `readable` says whether git could read the checkout at all, so a caller
 * deciding what a directory holds never has to walk its files to find out.
 */
export async function readCheckoutBranch(
  userId: string,
  dir: string,
  timeoutSeconds?: number,
): Promise<{ readable: boolean; branch: string }> {
  // Answers both questions at once, and keeps answering for a repo with no
  // commits yet, where `rev-parse HEAD` cannot.
  const result = await runGit(userId, {
    cwd: dir,
    args: ["branch", "--show-current"],
    allowFailure: true,
    timeoutSeconds,
  });
  return {
    readable: result.exitCode === 0,
    // Empty for a detached HEAD, which is not a branch anything can be pushed from.
    branch: result.stdout.trim(),
  };
}

/** What a checkout holds that git would refuse to throw away. */
export interface CheckoutDirt {
  /** Whether git sees nothing beyond the ignored paths. */
  clean: boolean;
  /** The changed paths, for a refusal to name. */
  paths: string[];
}

/**
 * What git sees in a checkout, beyond the ignored paths.
 *
 * Walking the whole tree is the expensive part, so this is asked last, after
 * the cheap questions have said the checkout has nothing else against it.
 * `ignore` names paths the toolchain rewrites on its own; changes to them are
 * left out. The changed paths come back with the answer so a refusal can name
 * them.
 */
export async function readCheckoutDirt(
  userId: string,
  dir: string,
  ignore: readonly string[],
  timeoutSeconds?: number,
): Promise<CheckoutDirt> {
  const { stdout } = await runGit(userId, {
    cwd: dir,
    args: [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--",
      ".",
      ...ignore.map((path) => `:(exclude)${path}`),
    ],
    timeoutSeconds,
  });
  const paths = parsePorcelainZ(stdout).map((file) => file.path);
  return { clean: paths.length === 0, paths };
}

/** Branch, position and changed files for a checkout. */
export async function readStatus(userId: string, dir: string): Promise<GitStatus> {
  const [status, head] = await Promise.all([
    runGit(userId, {
      cwd: dir,
      args: ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"],
    }),
    headSha(userId, dir),
  ]);
  return { ...parseStatusHeader(status.stdout), head, files: parsePorcelainZ(status.stdout) };
}

/** Every checkout of a repo, main worktree first. */
export async function listWorktrees(userId: string, repoDir: string): Promise<GitWorktreeEntry[]> {
  const { stdout } = await runGit(userId, {
    cwd: repoDir,
    args: ["worktree", "list", "--porcelain"],
  });
  return parseWorktreeList(stdout).map((entry) => ({
    ...entry,
    relative: coderPathRelativeTo(userId, entry.path) ?? entry.path,
  }));
}

/**
 * A checkout path for git, absolute.
 *
 * git resolves the path it is given against its own cwd, and that cwd is the
 * repo, so a workspace-relative path checks out inside the repo.
 */
function checkoutPath(userId: string, dir: string): string {
  return resolveCoderPath(userId, dir);
}

/**
 * Add a worktree on a new branch.
 *
 * The branch is created here rather than checked out, so two chats in one
 * project can never share a branch: the second `-b` fails and the caller
 * retries with a fresh name.
 */
export async function addWorktree(
  userId: string,
  options: { repoDir: string; dir: string; branch: string; base: string },
): Promise<void> {
  await runGit(userId, {
    cwd: options.repoDir,
    args: [
      "worktree",
      "add",
      "-b",
      options.branch,
      checkoutPath(userId, options.dir),
      options.base,
    ],
    timeoutSeconds: WORKTREE_TIMEOUT_SECONDS,
  });
}

/** Add a worktree on a branch that already exists. */
export async function addWorktreeOnBranch(
  userId: string,
  options: { repoDir: string; dir: string; branch: string },
): Promise<void> {
  await runGit(userId, {
    cwd: options.repoDir,
    args: ["worktree", "add", checkoutPath(userId, options.dir), options.branch],
    timeoutSeconds: WORKTREE_TIMEOUT_SECONDS,
  });
}

/**
 * Remove a worktree.
 *
 * Without `force`, a dirty tree is git's decision to refuse. With it, git is not
 * the last word: a locked checkout, or one holding a submodule, still refuses,
 * so the directory is deleted and its metadata pruned instead.
 */
export async function removeWorktree(
  userId: string,
  options: {
    repoDir: string;
    dir: string;
    force?: boolean;
    timeoutSeconds?: number | undefined;
  },
): Promise<void> {
  const path = checkoutPath(userId, options.dir);
  const timeoutSeconds = options.timeoutSeconds ?? REMOVE_TIMEOUT_SECONDS;

  if (!options.force) {
    await runGit(userId, {
      cwd: options.repoDir,
      args: ["worktree", "remove", path],
      timeoutSeconds,
    });
    return;
  }

  // git needs the flag twice before it lets go of a locked checkout or one
  // that holds a submodule.
  const result = await runGit(userId, {
    cwd: options.repoDir,
    args: ["worktree", "remove", "--force", "--force", path],
    allowFailure: true,
    timeoutSeconds,
  });
  if (result.exitCode === 0) return;

  console.warn(
    `[coder] git would not remove ${options.dir}, deleting it instead: ${failureMessage(result)}`,
  );
  await deleteWorktreeDirectory(userId, options.dir, timeoutSeconds);
  await pruneWorktrees(userId, options.repoDir, timeoutSeconds);
}

/** Delete a checkout's directory without asking git. */
export async function deleteWorktreeDirectory(
  userId: string,
  dir: string,
  timeoutSeconds: number = REMOVE_TIMEOUT_SECONDS,
): Promise<void> {
  const path = checkoutPath(userId, dir);
  const result = await runInWorkspace(userId, {
    cwd: ".",
    command: `rm -rf -- ${shellQuote(path)}`,
    timeoutSeconds,
  });
  if (result.exitCode !== 0) {
    throw new GitError(failureMessage(result), ["rm", "-rf", path], result);
  }
}

/** Drop metadata for worktrees whose directories are gone. */
export async function pruneWorktrees(
  userId: string,
  repoDir: string,
  timeoutSeconds?: number,
): Promise<void> {
  await runGit(userId, {
    cwd: repoDir,
    args: ["worktree", "prune"],
    allowFailure: true,
    timeoutSeconds,
  });
}

/** Line counts per changed path, staged and unstaged together against HEAD. */
export async function readNumstat(userId: string, dir: string): Promise<GitNumstat[]> {
  const { stdout } = await runGit(userId, {
    cwd: dir,
    args: ["diff", "--numstat", "-z", "HEAD"],
    allowFailure: true,
  });
  return parseNumstat(stdout);
}

/**
 * The unified diff for one path.
 *
 * An untracked file has nothing to diff against, so it is compared with an
 * empty one; git exits 1 for "the files differ", which is the normal case here.
 */
export async function readFileDiff(
  userId: string,
  options: { dir: string; path: string; staged?: boolean; untracked?: boolean },
): Promise<string> {
  const args = options.untracked
    ? ["diff", "--no-index", "--", "/dev/null", options.path]
    : options.staged
      ? ["diff", "--cached", "--", options.path]
      : ["diff", "--", options.path];

  const result = await runGit(userId, {
    cwd: options.dir,
    args,
    allowFailure: options.untracked === true,
  });
  return result.stdout || result.stderr;
}

/** One file's contents from a worktree, or null when it is missing. */
export async function readWorktreeFile(
  userId: string,
  dir: string,
  path: string,
): Promise<string | null> {
  const result = await runInWorkspace(userId, {
    cwd: dir,
    command: `cat ${shellQuote(path)}`,
    timeoutSeconds: 10,
  });
  if (result.exitCode !== 0) return null;
  return result.stdout;
}

/** A ref's full sha, or null when the repo has no such commit. */
export async function resolveCommit(
  userId: string,
  dir: string,
  ref: string,
): Promise<string | null> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    allowFailure: true,
  });
  return result.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** The git tree that holds no paths, used as a root commit's base. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * The paths a commit changed, with their line counts.
 *
 * The base is the commit's first parent, or the empty tree for a root
 * commit; a merge is diffed against its first parent as well.
 */
export async function readCommitDiff(
  userId: string,
  dir: string,
  sha: string,
): Promise<CommitDiffFile[]> {
  const { stdout: parents } = await runGit(userId, {
    cwd: dir,
    args: ["rev-list", "--parents", "-n1", sha],
  });
  const fields = parents.trim().split(/\s+/).filter(Boolean);
  // diff-tree wants a tree on both sides; the file entries want null for a
  // root commit, whose original side is simply empty.
  const baseTree = fields[1] ?? EMPTY_TREE;
  const baseRef = fields[1] ?? null;

  const [nameStatus, numstat] = await Promise.all([
    runGit(userId, {
      cwd: dir,
      args: ["diff-tree", "-r", "-M", "--no-commit-id", "--name-status", "-z", baseTree, sha],
    }),
    runGit(userId, {
      cwd: dir,
      args: ["diff-tree", "-r", "-M", "--no-commit-id", "--numstat", "-z", baseTree, sha],
    }),
  ]);

  const counts = new Map(parseNumstat(numstat.stdout).map((entry) => [entry.path, entry] as const));
  return parseDiffTreeNameStatus(nameStatus.stdout).map((file) => {
    const count =
      counts.get(file.path) ?? (file.originalPath ? counts.get(file.originalPath) : undefined);
    return { ...file, added: count?.added ?? null, deleted: count?.deleted ?? null, baseRef };
  });
}

/** One path's bytes at a ref, or null when the ref has no such path. */
export async function readBlobAt(
  userId: string,
  dir: string,
  ref: string,
  path: string,
): Promise<string | null> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["show", `${ref}:${path}`],
    allowFailure: true,
  });
  if (result.exitCode !== 0) return null;
  return result.stdout;
}

/**
 * One path's bytes at a ref, or null when the ref has no such path.
 *
 * The exec stream decodes stdout as text, so the bytes travel as base64; a
 * binary blob read as utf8 would reach the browser mangled.
 */
export async function readBlobBytesAt(
  userId: string,
  dir: string,
  ref: string,
  path: string,
): Promise<Buffer | null> {
  const result = await runInWorkspace(userId, {
    cwd: dir,
    command: `git --no-pager cat-file blob ${shellQuote(`${ref}:${path}`)} | base64 -w0`,
  });
  if (result.exitCode !== 0 || !result.stdout.trim()) return null;
  return Buffer.from(result.stdout, "base64");
}

/** One path's size in bytes at a ref, or null when the ref has no such path. */
export async function blobSizeAt(
  userId: string,
  dir: string,
  ref: string,
  path: string,
): Promise<number | null> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["cat-file", "-s", `${ref}:${path}`],
    allowFailure: true,
  });
  if (result.exitCode !== 0) return null;
  return Number(result.stdout.trim());
}

/** Recent commits on the current branch, or the ones a range carries. */
export async function readLog(
  userId: string,
  dir: string,
  limit = 20,
  range?: string,
): Promise<GitCommit[]> {
  const format = ["%H", "%h", "%aI", "%an", "%s", "%D"].join("%x1f") + "%x1e";
  const { stdout } = await runGit(userId, {
    cwd: dir,
    args: ["log", ...(range ? [range] : []), `-n${limit}`, `--format=${format}`],
    allowFailure: true,
  });
  return parseLog(stdout);
}

/**
 * The commits on HEAD that a remote-tracking ref does not have.
 *
 * Asked of one ref at a time, because a chat's branch has its own upstream and
 * a sibling worktree's commits are not this panel's business.
 */
export async function readUnpushedShas(
  userId: string,
  dir: string,
  upstream: string,
): Promise<Set<string>> {
  if (!upstream) return new Set();
  const result = await runGit(userId, {
    cwd: dir,
    args: ["rev-list", `${upstream}..HEAD`],
    allowFailure: true,
  });
  return new Set(result.stdout.split("\n").filter(Boolean));
}

/** The repo's local branches, most recently committed first. */
export async function readBranches(userId: string, dir: string): Promise<GitBranchEntry[]> {
  const { stdout } = await runGit(userId, {
    cwd: dir,
    args: [
      "branch",
      "--list",
      "--sort=-committerdate",
      "--format=%(refname:short)%09%(upstream:short)%09%(HEAD)",
    ],
    allowFailure: true,
  });
  return parseBranches(stdout);
}

/** How many stashes the repo holds. */
export async function readStashCount(userId: string, dir: string): Promise<number> {
  const result = await runGit(userId, {
    cwd: dir,
    args: ["stash", "list", "--format=%gd"],
    allowFailure: true,
  });
  return result.stdout.split("\n").filter(Boolean).length;
}

/** A repo's remotes, as `git remote -v` lists them. */
export async function readRemotes(userId: string, dir: string): Promise<GitRemote[]> {
  const result = await runGit(userId, { cwd: dir, args: ["remote", "-v"], allowFailure: true });
  return parseRemotes(result.stdout);
}

/**
 * Whether the repo has anywhere to push to.
 *
 * A project started empty has no remote, and its commits stay local by design.
 */
async function hasRemote(userId: string, dir: string): Promise<boolean> {
  const remotes = await runGit(userId, { cwd: dir, args: ["remote"], allowFailure: true });
  return remotes.exitCode === 0 && remotes.stdout.trim() !== "";
}

/**
 * Whether a repo has nothing to lose: a clean tree and no commit that exists
 * only here.
 *
 * Used before a project's directory is deleted, so a checkout is never removed
 * while it holds the only copy of something. Without a remote there is no copy
 * to keep anywhere else, so the tree is the whole question.
 */
export async function isRepoFullyPushed(userId: string, dir: string): Promise<boolean> {
  const status = await readStatus(userId, dir);
  if (status.files.length > 0) return false;
  if (!(await hasRemote(userId, dir))) return true;

  const unpushed = await runGit(userId, {
    cwd: dir,
    args: ["log", "--branches", "--not", "--remotes", "--format=%H"],
    allowFailure: true,
  });
  return unpushed.stdout.trim() === "";
}

/**
 * Whether one branch has commits git does not already have on a remote.
 *
 * Scoped to the branch on purpose: a sibling worktree's unpushed commits are
 * that chat's work, and asking about every branch would keep a clean checkout
 * around because of them.
 */
export async function isBranchPushed(
  userId: string,
  dir: string,
  branch: string,
  timeoutSeconds?: number,
): Promise<boolean> {
  const unpushed = await runGit(userId, {
    cwd: dir,
    args: ["log", branch, "--not", "--remotes", "--format=%H"],
    allowFailure: true,
    timeoutSeconds,
  });
  return unpushed.stdout.trim() === "";
}

/**
 * Delete one local branch.
 *
 * `update-ref -d` is idempotent, so a branch that is already gone is not an
 * error. The commits go with it, so the caller checks for unpushed work first,
 * and the name is a full ref so a branch called `-D` stays a name.
 */
export async function deleteBranch(
  userId: string,
  options: {
    repoDir: string;
    branch: string;
    timeoutSeconds?: number | undefined;
  },
): Promise<void> {
  await runGit(userId, {
    cwd: options.repoDir,
    args: ["update-ref", "-d", `refs/heads/${options.branch}`],
    timeoutSeconds: options.timeoutSeconds,
  });
}
