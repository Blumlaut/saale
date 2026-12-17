/**
 * One GitHub REST request, with the headers and timeout every caller shares.
 *
 * The token is the caller's to resolve (`access.ts`), because what a call may
 * use depends on the account's source and on whether a repository anchors it.
 * This module imports nothing of its own, so the release lookup can reach it
 * without the server-side half of the module.
 */

export const GITHUB_API_URL = "https://api.github.com";

/** The API version every request pins, so GitHub answers in one shape. */
const API_VERSION = "2022-11-28";

const USER_AGENT = "saale";

/** No GitHub read is worth waiting longer than this. */
export const GITHUB_API_TIMEOUT_MS = 10_000;

export interface GithubApiRequest {
  /** A token to send, or null for an anonymous call. */
  token?: string | null;
  timeoutMs?: number;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** `no-store` for a read that must not be answered from a cache. */
  cache?: RequestCache;
}

/** Send one request to GitHub and hand back the response, whatever its status. */
export async function githubApiFetch(
  url: string,
  options: GithubApiRequest = {},
): Promise<Response> {
  const { token, timeoutMs = GITHUB_API_TIMEOUT_MS, headers, ...rest } = options;
  return fetch(url, {
    ...rest,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": USER_AGENT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
}
