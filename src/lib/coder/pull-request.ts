/**
 * The pull request a chat's branch has, through `gh`.
 *
 * `gh` is already in the sandbox image and the account's own login (or
 * `GH_TOKEN` among their sandbox variables) is what answers, so the panel never
 * holds a token of its own. A repo with no pull request, no `gh`, or no network
 * is not an error here: the panel shows the branch without a badge, which is
 * what it shows on a repo that has never had one.
 *
 * `userId` names the workspace the chat runs in and `actorId` the account whose
 * GitHub credential `gh` carries. On a project shared with a member they differ:
 * the member's own connection opens and reads the pull request.
 */

import { GitActionNotReadyError, GitActionRefusedError, runGitAction } from "./actions";
import { checkoutOf } from "./checkout";
import { loadCoderSession } from "./changes";
import { branchCommitRange } from "./pull-request-draft-rules";
import { GitError, readLog, runInWorkspace, shellQuote } from "./git";
import { prisma } from "@/lib/db";
import {
  NO_CREDENTIAL_ENV,
  resolveActorGithubCredential,
  resolveGithubUserEnv,
} from "@/lib/github";

/** A question about a branch: short, and the panel can ask again later. */
const VIEW_TIMEOUT_SECONDS = 30;

/** Opening a pull request talks to the forge, and a slow one must not be cut short. */
const CREATE_TIMEOUT_SECONDS = 300;

/** A cached state older than this is worth another question to the forge. */
const PR_REFRESH_MS = 5 * 60_000;

/** How many rows one list read refreshes, so a big board stays one round trip. */
const MAX_PR_REFRESHES = 3;

/** A pull request in one of these states cannot move again. */
const TERMINAL_PR_STATES = new Set(["MERGED", "CLOSED"]);

/** The title suggestion reads two commits: one, or enough to know it is more. */
const TITLE_SUGGESTION_COMMIT_LIMIT = 2;

/** Chats a refresh is already running for, so overlapping reads do not double up. */
const refreshing = new Set<string>();

/** One entry of the rollup, with the name the forge gave it. */
export interface PullRequestCheckRun {
  name: string;
  outcome: "passed" | "failed" | "pending";
}

/** The check counts a badge shows, whatever kind of check they came from. */
export interface PullRequestChecks {
  passed: number;
  failed: number;
  pending: number;
  runs: PullRequestCheckRun[];
}

/** One pull request, as the panel needs it. */
export interface CoderPullRequest {
  number: number;
  title: string;
  /** OPEN, MERGED or CLOSED. */
  state: string;
  url: string;
  draft: boolean;
  /** The forge's review answer, e.g. APPROVED. Null when nobody reviewed. */
  reviewDecision: string | null;
  checks: PullRequestChecks | null;
}

/** The chat's checkout and the token `gh` should use, or null when it has none. */
async function ghTarget(
  userId: string,
  sessionId: string,
  actorId: string,
): Promise<{ dir: string; env: Record<string, string>; ownEnv: Record<string, string> } | null> {
  const session = await loadCoderSession(userId, sessionId);
  if (!session) return null;
  const checkout = checkoutOf(session);
  if (!checkout) return null;

  const { token, ownEnv } = await resolveActorGithubCredential(actorId, `gh in ${checkout.path}`);
  const env: Record<string, string> = token
    ? { GH_TOKEN: token }
    : actorId === userId
      ? {}
      : { ...NO_CREDENTIAL_ENV };
  return {
    dir: checkout.path,
    env,
    // Who the account is, before Saale's own credential replaced its variable.
    ownEnv,
  };
}

/** The `state` or `conclusion` of one entry in a status check rollup. */
function checkOutcome(entry: Record<string, unknown>): "passed" | "failed" | "pending" {
  const verdict = String(entry.conclusion ?? entry.state ?? "").toUpperCase();
  if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(verdict)) return "passed";
  if (
    ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
      verdict,
    )
  ) {
    return "failed";
  }
  return "pending";
}

/** The rollup as three counts and the named runs behind them, or null when the pull request ran no checks. */
function countChecks(rollup: unknown): PullRequestChecks | null {
  if (!Array.isArray(rollup) || rollup.length === 0) return null;
  const counts = { passed: 0, failed: 0, pending: 0 };
  const runs: PullRequestCheckRun[] = [];
  for (const entry of rollup) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Record<string, unknown>;
    const outcome = checkOutcome(value);
    counts[outcome] += 1;
    runs.push({ name: String(value.name ?? value.context ?? ""), outcome });
  }
  return { ...counts, runs };
}

/**
 * The pull request the checkout's branch is on, or null when it has none.
 *
 * Every failure reads as "no pull request": a project whose remote is not a
 * forge, a branch never pushed, and a token without the scope all end the same
 * way, and none of them should put an error in a panel that is otherwise fine.
 */
export async function readPullRequest(
  userId: string,
  sessionId: string,
  actorId: string = userId,
): Promise<CoderPullRequest | null> {
  const read = await readPullRequestState(userId, sessionId, actorId);
  return read.pullRequest;
}

/**
 * A read of the forge, and whether it answered about the branch at all.
 *
 * `known: false` is a missing checkout, a missing token or a forge the command
 * could not reach. It is what keeps a cached state from being cleared by a
 * question nobody answered.
 */
async function readPullRequestState(
  userId: string,
  sessionId: string,
  actorId: string,
): Promise<{ pullRequest: CoderPullRequest | null; known: boolean }> {
  const target = await ghTarget(userId, sessionId, actorId);
  if (!target) return { pullRequest: null, known: false };

  const result = await runInWorkspace(userId, {
    cwd: target.dir,
    command: "gh pr view --json number,title,state,url,isDraft,reviewDecision,statusCheckRollup",
    env: target.env,
    timeoutSeconds: VIEW_TIMEOUT_SECONDS,
  });
  if (result.exitCode !== 0) {
    const message = result.stderr.trim();
    // gh says "no pull requests found" here, which is an answer, not a failure.
    if (/no pull requests found/i.test(message)) return { pullRequest: null, known: true };
    if (!/not a git repository|no remotes/i.test(message)) {
      console.warn(`[coder] gh could not read the pull request for ${target.dir}: ${message}`);
    }
    return { pullRequest: null, known: false };
  }

  return { pullRequest: parsePullRequest(result.stdout), known: true };
}

/**
 * What the forge last said about the chat's branch, kept on the chat row.
 *
 * The landing page draws a badge for every chat it lists, and a `gh` round trip
 * per row is not something a list that polls can afford, so the answer is
 * written down here and refreshed in the background.
 */
async function savePullRequest(
  userId: string,
  sessionId: string,
  read: { pullRequest: CoderPullRequest | null; known: boolean },
): Promise<void> {
  try {
    await prisma.chatSession.updateMany({
      where: { id: sessionId, userId },
      // A question nobody answered still counts as asked, so the list does not
      // go on asking it on every poll.
      data: read.known
        ? {
            prNumber: read.pullRequest?.number ?? null,
            prState: read.pullRequest?.state ?? null,
            prDraft: read.pullRequest?.draft ?? null,
            prUrl: read.pullRequest?.url ?? null,
            prCheckedAt: new Date(),
          }
        : { prCheckedAt: new Date() },
    });
  } catch (err) {
    console.error(`Failed to cache the pull request of chat ${sessionId}:`, err);
  }
}

/** Ask the forge about the branch and write down what it said. */
export async function syncPullRequest(
  userId: string,
  sessionId: string,
  actorId: string = userId,
): Promise<CoderPullRequest | null> {
  const read = await readPullRequestState(userId, sessionId, actorId);
  await savePullRequest(userId, sessionId, read);
  return read.pullRequest;
}

/** A chat row as far as a pull request refresh is concerned. */
export interface PullRequestCacheRow {
  id: string;
  pullRequest: { state: string } | null;
  /** When `gh` last answered, with a pull request or without one. */
  pullRequestCheckedAt: Date | null;
}

/**
 * Re-ask the forge about the pull requests a list is about to show stale.
 *
 * A merged pull request only says so once somebody asks again, and the row that
 * carries it is the one the user reads. The list route calls this without
 * waiting for it: the response carries what is cached, and the next poll of the
 * list carries the answer.
 */
export async function refreshStalePullRequests(
  userId: string,
  chats: readonly PullRequestCacheRow[],
): Promise<void> {
  const now = Date.now();
  const stale = chats
    .filter((chat) => {
      if (refreshing.has(chat.id)) return false;
      // A chat nobody asked about gets one question, so a badge appears for a
      // pull request opened outside the app without every row costing a call.
      if (!chat.pullRequestCheckedAt) return true;
      // Asked, and the branch had none: nothing to keep asking about.
      if (!chat.pullRequest) return false;
      if (TERMINAL_PR_STATES.has(chat.pullRequest.state)) return false;
      return now - chat.pullRequestCheckedAt.getTime() > PR_REFRESH_MS;
    })
    .slice(0, MAX_PR_REFRESHES);

  await Promise.all(
    stale.map(async (chat) => {
      refreshing.add(chat.id);
      try {
        await syncPullRequest(userId, chat.id);
      } catch (err) {
        console.error(`Failed to refresh the pull request of chat ${chat.id}:`, err);
      } finally {
        refreshing.delete(chat.id);
      }
    }),
  );
}

/** `gh pr view --json` output as a pull request, or null when it is not one. */
export function parsePullRequest(stdout: string): CoderPullRequest | null {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const value = body as Record<string, unknown>;
  const number = Number(value.number);
  if (!Number.isFinite(number) || number <= 0) return null;

  return {
    number,
    title: String(value.title ?? ""),
    state: String(value.state ?? "OPEN"),
    url: String(value.url ?? ""),
    draft: value.isDraft === true,
    reviewDecision: typeof value.reviewDecision === "string" ? value.reviewDecision : null,
    checks: countChecks(value.statusCheckRollup),
  };
}

/** Why opening a pull request failed, in words the panel can show. */
export class PullRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PullRequestError";
  }
}

/**
 * The branch on the remote, because `gh pr create` has nothing else to open.
 *
 * A chat's branch stays local until somebody pushes it, which is the ordinary
 * state of work in progress, so the button that opens the pull request is where
 * the push belongs.
 */
async function pushBranch(userId: string, sessionId: string, actorId: string): Promise<void> {
  try {
    const pushed = await runGitAction(userId, sessionId, { action: "push" }, actorId);
    if (!pushed) throw new PullRequestError("This chat has no branch to push.");
  } catch (err) {
    if (err instanceof PullRequestError) throw err;
    if (
      err instanceof GitActionRefusedError ||
      err instanceof GitActionNotReadyError ||
      err instanceof GitError
    ) {
      throw new PullRequestError(err.message);
    }
    throw err;
  }
}

/**
 * Open a pull request for the branch.
 *
 * A title from the dialog goes to `gh` as written. Without one, `--fill`
 * keeps the old behaviour: the title comes from the branch's first commit and
 * the body from the rest.
 */
export async function createPullRequest(
  userId: string,
  sessionId: string,
  options: { draft: boolean; title?: string | undefined; body?: string | undefined },
  actorId: string = userId,
): Promise<CoderPullRequest> {
  const target = await ghTarget(userId, sessionId, actorId);
  if (!target) throw new PullRequestError("This chat has no checkout to open a pull request from.");

  await pushBranch(userId, sessionId, actorId);

  // The author GitHub records is the token's. An installation token names the
  // app's bot, so this one call uses the person's own authorization: the chat
  // pushed the branch under its installation token, and opening the pull request
  // is the moment the work has to belong to somebody.
  const authorEnv = await resolveGithubUserEnv(actorId, target.ownEnv).catch((err: unknown) => {
    console.error(`Failed to resolve the GitHub author for ${target.dir}:`, err);
    return {};
  });

  const title = options.title?.trim() ?? "";
  const args = title ? ["pr", "create", "--title", title] : ["pr", "create", "--fill"];
  // gh prompts for a body when only --title is given, so pass one either way.
  if (title) args.push("--body", options.body?.trim() ?? "");
  if (options.draft) args.push("--draft");
  const result = await runInWorkspace(userId, {
    cwd: target.dir,
    command: ["gh", ...args].map(shellQuote).join(" "),
    env: { ...target.env, ...authorEnv },
    timeoutSeconds: CREATE_TIMEOUT_SECONDS,
  });
  if (result.exitCode !== 0) {
    throw new PullRequestError(
      result.stderr.trim() || result.stdout.trim() || "gh could not open a pull request.",
    );
  }

  // `gh pr create` prints the URL it made; the badge reads its state after.
  const url = result.stdout.trim().split("\n").filter(Boolean).pop() ?? "";
  const pullRequest = await syncPullRequest(userId, sessionId, actorId);
  return (
    pullRequest ?? {
      number: 0,
      title: "",
      state: "OPEN",
      url,
      draft: options.draft,
      reviewDecision: null,
      checks: null,
    }
  );
}

/**
 * The title a one-commit branch's pull request takes: that commit's subject.
 *
 * Null for any other number of commits, so the dialog leaves the title to the
 * user or to the draft model. The range is the branch's own commits, the same
 * one the draft model reads.
 */
export async function suggestPullRequestTitle(
  userId: string,
  sessionId: string,
): Promise<string | null> {
  const session = await loadCoderSession(userId, sessionId);
  const checkout = session ? checkoutOf(session) : null;
  if (!session || !checkout) return null;

  const range = branchCommitRange(checkout.baseSha);
  const [only, second] = await readLog(userId, checkout.path, TITLE_SUGGESTION_COMMIT_LIMIT, range);
  if (!only || second) return null;
  return only.subject.trim() || null;
}
