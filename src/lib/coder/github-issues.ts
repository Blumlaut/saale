/**
 * Reading a project's GitHub issues and pull requests.
 *
 * The API is GitHub's public one, so a public repository needs no credential;
 * a token the account has is sent when there is one (the app's, its GH_TOKEN
 * variable, or its workspace gh login), which lifts the rate limit and reaches
 * private repositories. Answers are cached in Redis per account, for a minute
 * with a token and five without one, because a rail poll has to stay inside
 * GitHub's quota and one account's answer must never answer for another's.
 */

import { getRedis } from "@/lib/redis";
import {
  resolveGithubCommandEnv,
  resolveGithubUserEnv,
} from "@/lib/integrations/github-credentials";
import { resolveSandboxEnvVar } from "@/lib/sandbox/env";
import { readGithubCliToken } from "./github-token";
import type { GithubRepoRef } from "./remote-url";
import {
  THREAD_LIST_PAGE_SIZE,
  type RepoThreadComment,
  type RepoThreadDetail,
  type RepoThreadSummary,
} from "./issue-types";
import type { ThreadKind } from "./issue-path";

const API_BASE = "https://api.github.com";

/** Neither the list nor a single thread is worth waiting longer for. */
const REQUEST_TIMEOUT_MS = 10_000;

/** How long a list answer stands; a refresh button skips the cache. */
const LIST_CACHE_SECONDS = 60;

/** Without a token GitHub's quota is 60 requests an hour, so the cache stands longer. */
const ANONYMOUS_LIST_CACHE_SECONDS = 300;

/** A thread and its comments move less than the list. */
const DETAIL_CACHE_SECONDS = 120;

/** Items one list read asks for, PRs included on the issues endpoint. */
const LIST_PAGE_SIZE = THREAD_LIST_PAGE_SIZE;

/** Comments one thread read asks for. */
const COMMENT_PAGE_SIZE = 50;

/** An issue body is read by a model, which does not need a novel. */
const MAX_BODY_CHARS = 12_000;

/** Likewise a single comment. */
const MAX_COMMENT_CHARS = 4_000;

const USER_AGENT = "saale";
const API_VERSION = "2022-11-28";

/** Which threads a list read asks for. */
export const THREAD_STATE_FILTERS = ["open", "closed", "all"] as const;

export type ThreadStateFilter = (typeof THREAD_STATE_FILTERS)[number];

export function isThreadStateFilter(value: unknown): value is ThreadStateFilter {
  return typeof value === "string" && (THREAD_STATE_FILTERS as readonly string[]).includes(value);
}

/** Why GitHub's answer could not be used, in words the rail can show. */
export class GithubRepoError extends Error {
  constructor(
    message: string,
    /** 404: no such public repository; 429: rate limited; 502: anything else. */
    readonly status: 404 | 429 | 502,
  ) {
    super(message);
    this.name = "GithubRepoError";
  }
}

interface GithubUser {
  login?: string;
  avatar_url?: string;
}

interface GithubLabel {
  name?: string;
}

interface GithubIssueItem {
  number?: number;
  title?: string;
  state?: string;
  body?: string | null;
  user?: GithubUser | null;
  labels?: (GithubLabel | string)[];
  comments?: number;
  updated_at?: string;
  html_url?: string;
  pull_request?: unknown;
}

interface GithubPullItem extends GithubIssueItem {
  merged_at?: string | null;
  draft?: boolean;
}

interface GithubCommentItem {
  id?: number | string;
  user?: GithubUser | null;
  body?: string | null;
  created_at?: string;
}

/** Text cut to a budget, marked where it was cut. */
function clip(text: string | null | undefined, max: number): string {
  const cleaned = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max)}\n\n…`;
}

function labelsOf(labels: GithubIssueItem["labels"]): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((label) => (typeof label === "string" ? label : (label?.name ?? "")))
    .filter((name): name is string => name.length > 0);
}

function updatedAtOf(value: string | undefined): string {
  const parsed = value ? new Date(value) : new Date(0);
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}

function threadNumber(item: GithubIssueItem): number | null {
  const number = Number(item.number);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function mapIssue(repo: GithubRepoRef, item: GithubIssueItem): RepoThreadSummary | null {
  const number = threadNumber(item);
  if (number === null) return null;
  return {
    number,
    kind: "issue",
    title: String(item.title ?? "Untitled issue"),
    state: String(item.state ?? "open").toLowerCase(),
    draft: false,
    author: item.user?.login ?? null,
    avatarUrl: item.user?.avatar_url ?? null,
    labels: labelsOf(item.labels),
    commentCount: Number(item.comments ?? 0) || 0,
    body: clip(item.body, MAX_BODY_CHARS),
    updatedAt: updatedAtOf(item.updated_at),
    url: item.html_url ?? `${repo.url}/issues/${number}`,
  };
}

function mapPull(repo: GithubRepoRef, item: GithubPullItem): RepoThreadSummary | null {
  const number = threadNumber(item);
  if (number === null) return null;
  return {
    number,
    kind: "pr",
    title: String(item.title ?? "Untitled pull request"),
    state: item.merged_at ? "merged" : String(item.state ?? "open").toLowerCase(),
    draft: item.draft === true,
    author: item.user?.login ?? null,
    avatarUrl: item.user?.avatar_url ?? null,
    labels: labelsOf(item.labels),
    commentCount: Number(item.comments ?? 0) || 0,
    body: clip(item.body, MAX_BODY_CHARS),
    updatedAt: updatedAtOf(item.updated_at),
    url: item.html_url ?? `${repo.url}/pull/${number}`,
  };
}

function mapComment(item: GithubCommentItem, index: number): RepoThreadComment {
  return {
    id: String(item.id ?? index),
    author: item.user?.login ?? null,
    avatarUrl: item.user?.avatar_url ?? null,
    body: clip(item.body, MAX_COMMENT_CHARS),
    createdAt: updatedAtOf(item.created_at),
  };
}

/** A GitHub refusal as something the panel can say. */
async function refusal(response: Response, url: string): Promise<GithubRepoError> {
  if (response.status === 404) {
    const thread = /\/repos\/[^/]+\/[^/]+\/(?:issues|pulls)\/\d+(?:\/|$)/.test(url);
    return new GithubRepoError(
      thread
        ? "GitHub could not find that issue or pull request."
        : "GitHub could not read this repository. Connect GitHub for private repositories, or check the project's remote.",
      404,
    );
  }
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (response.status === 429 || (response.status === 403 && remaining === "0")) {
    return new GithubRepoError(
      "GitHub is limiting requests right now. Try again in a few minutes.",
      429,
    );
  }
  const body = await response.text().catch((err: unknown) => {
    console.error(`Failed to read GitHub's refusal for ${url}:`, err);
    return "";
  });
  console.error(`GitHub answered ${response.status} for ${url}: ${body.slice(0, 300)}`);
  return new GithubRepoError(`GitHub answered ${response.status}.`, 502);
}

async function requestJson<T>(url: string, token: string | null): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": USER_AGENT,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    console.error(`Failed to reach GitHub at ${url}:`, err);
    throw new GithubRepoError("GitHub could not be reached.", 502);
  }
  if (!response.ok) throw await refusal(response, url);
  try {
    return (await response.json()) as T;
  } catch (err) {
    console.error(`Failed to read GitHub's answer for ${url}:`, err);
    throw new GithubRepoError("GitHub sent an answer that could not be read.", 502);
  }
}

/**
 * A credential for the request: the app's token when it owns the account's
 * GitHub source, the account's own GH_TOKEN variable, or the workspace's gh
 * login when neither of those answers.
 */
async function readToken(userId: string): Promise<string | null> {
  const ownToken = await resolveSandboxEnvVar(userId, "GH_TOKEN").catch((err: unknown) => {
    console.error(`Failed to read the GitHub token variable for ${userId}:`, err);
    return null;
  });
  const [commandEnv, userEnv] = await Promise.all([
    resolveGithubCommandEnv(userId).catch((err: unknown) => {
      console.error(`Failed to resolve a GitHub token for ${userId}:`, err);
      return {} as Record<string, string>;
    }),
    resolveGithubUserEnv(userId, ownToken ? { GH_TOKEN: ownToken } : {}).catch((err: unknown) => {
      console.error(`Failed to resolve the GitHub user token for ${userId}:`, err);
      return {} as Record<string, string>;
    }),
  ]);
  const token = commandEnv.GH_TOKEN || userEnv.GH_TOKEN || ownToken;
  if (token) return token;
  return readGithubCliToken(userId);
}

async function readCache<T>(key: string): Promise<T | null> {
  try {
    const raw = await getRedis().get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (err) {
    console.error(`Failed to read the GitHub cache ${key}:`, err);
    return null;
  }
}

async function writeCache(key: string, value: unknown, seconds: number): Promise<void> {
  try {
    await getRedis().setex(key, seconds, JSON.stringify(value));
  } catch (err) {
    console.error(`Failed to cache the GitHub answer ${key}:`, err);
  }
}

/** One repository's open or closed threads, issues and pull requests apart. */
export interface RepoThreadList {
  issues: RepoThreadSummary[];
  pullRequests: RepoThreadSummary[];
}

/** Reads in flight by cache key, so the rail and a list share one request. */
const listInflight = new Map<string, Promise<RepoThreadList>>();
const detailInflight = new Map<string, Promise<RepoThreadDetail>>();

function forgotInflight<T>(map: Map<string, Promise<T>>, key: string, promise: Promise<T>) {
  const clear = () => {
    if (map.get(key) === promise) map.delete(key);
  };
  void promise.then(clear, clear);
}

async function fetchRepoThreads(
  userId: string,
  repo: GithubRepoRef,
  state: ThreadStateFilter,
  cacheKey: string,
): Promise<RepoThreadList> {
  const token = await readToken(userId);
  const base = `${API_BASE}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  // GitHub's issues endpoint lists pull requests too, so the two reads are
  // split here: one asks for the repo's issues, one for its pull requests.
  const [issueItems, pullItems] = await Promise.all([
    requestJson<GithubIssueItem[]>(
      `${base}/issues?state=${state}&sort=updated&direction=desc&per_page=${LIST_PAGE_SIZE}`,
      token,
    ),
    requestJson<GithubPullItem[]>(
      `${base}/pulls?state=${state}&sort=updated&direction=desc&per_page=${LIST_PAGE_SIZE}`,
      token,
    ),
  ]);

  const prComments = new Map<number, number>();
  for (const item of issueItems) {
    const number = threadNumber(item);
    if (item.pull_request && number !== null && typeof item.comments === "number") {
      prComments.set(number, item.comments);
    }
  }

  const list: RepoThreadList = {
    issues: issueItems
      .filter((item) => !item.pull_request)
      .map((item) => mapIssue(repo, item))
      .filter((item): item is RepoThreadSummary => item !== null),
    pullRequests: pullItems
      .map((item) => mapPull(repo, item))
      .map((item) =>
        item && item.commentCount === 0
          ? { ...item, commentCount: prComments.get(item.number) ?? 0 }
          : item,
      )
      .filter((item): item is RepoThreadSummary => item !== null),
  };
  await writeCache(cacheKey, list, token ? LIST_CACHE_SECONDS : ANONYMOUS_LIST_CACHE_SECONDS);
  return list;
}

/**
 * The repository's issues and pull requests, newest activity first.
 *
 * `refresh` skips the cache, for the rail's refresh button.
 */
export async function listRepoThreads(
  userId: string,
  repo: GithubRepoRef,
  options: { state?: ThreadStateFilter; refresh?: boolean } = {},
): Promise<RepoThreadList> {
  const state = options.state ?? "open";
  const cacheKey = `saale:gh:${userId}:issues:${repo.owner}/${repo.name}:${state}`;
  const bypass = options.refresh === true;
  if (!bypass) {
    const cached = await readCache<RepoThreadList>(cacheKey);
    if (cached) return cached;
    const pending = listInflight.get(cacheKey);
    if (pending) return pending;
  }

  const load = fetchRepoThreads(userId, repo, state, cacheKey);
  if (bypass) return load;
  listInflight.set(cacheKey, load);
  forgotInflight(listInflight, cacheKey, load);
  return load;
}

async function fetchRepoThread(
  userId: string,
  repo: GithubRepoRef,
  kind: ThreadKind,
  number: number,
  cacheKey: string,
): Promise<RepoThreadDetail> {
  const token = await readToken(userId);
  const base = `${API_BASE}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
  const [item, comments] = await Promise.all([
    requestJson<GithubIssueItem>(
      kind === "pr" ? `${base}/pulls/${number}` : `${base}/issues/${number}`,
      token,
    ),
    requestJson<GithubCommentItem[]>(
      `${base}/issues/${number}/comments?per_page=${COMMENT_PAGE_SIZE}`,
      token,
    ),
  ]);

  const summary = kind === "pr" ? mapPull(repo, item) : mapIssue(repo, item);
  if (!summary) throw new GithubRepoError("GitHub did not answer with that thread.", 502);

  const mapped = Array.isArray(comments) ? comments.map(mapComment) : [];
  const detail: RepoThreadDetail = {
    ...summary,
    commentCount: item.comments === undefined ? mapped.length : summary.commentCount,
    comments: mapped,
  };
  await writeCache(cacheKey, detail, DETAIL_CACHE_SECONDS);
  return detail;
}

/** One issue or pull request with its body and comments. */
export async function getRepoThread(
  userId: string,
  repo: GithubRepoRef,
  kind: ThreadKind,
  number: number,
  options: { refresh?: boolean } = {},
): Promise<RepoThreadDetail> {
  const cacheKey = `saale:gh:${userId}:thread:${repo.owner}/${repo.name}:${kind}:${number}`;
  const bypass = options.refresh === true;
  if (!bypass) {
    const cached = await readCache<RepoThreadDetail>(cacheKey);
    if (cached) return cached;
    const pending = detailInflight.get(cacheKey);
    if (pending) return pending;
  }

  const load = fetchRepoThread(userId, repo, kind, number, cacheKey);
  if (bypass) return load;
  detailInflight.set(cacheKey, load);
  forgotInflight(detailInflight, cacheKey, load);
  return load;
}
