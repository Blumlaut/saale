// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Reading a public GitHub repository's issues and pull requests.
 *
 * The network and Redis are stubbed: what matters is that GitHub's two
 * endpoints are kept apart, that a refusal says why, and that a cache answer
 * costs no request.
 */

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  setex: vi.fn(),
  commandEnv: vi.fn(),
  userEnv: vi.fn(),
  envVar: vi.fn(),
  cliToken: vi.fn(),
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({ get: mocks.get, setex: mocks.setex }),
}));

vi.mock("@/lib/integrations/github-credentials", () => ({
  resolveGithubCommandEnv: mocks.commandEnv,
  resolveGithubUserEnv: mocks.userEnv,
}));

vi.mock("@/lib/sandbox/env", () => ({
  resolveSandboxEnvVar: mocks.envVar,
}));

vi.mock("@/lib/coder/github-token", () => ({
  readGithubCliToken: mocks.cliToken,
}));

import { getRepoThread, GithubRepoError, listRepoThreads } from "@/lib/coder/github-issues";

const REPO = { owner: "acme", name: "saale", url: "https://github.com/acme/saale" };
const USER = "user-1";
const UPDATED = "2026-01-02T00:00:00Z";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const ISSUE = {
  number: 4,
  title: "Crash on save",
  state: "open",
  body: "It crashes.",
  user: { login: "ann", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
  labels: [{ name: "bug" }, "upload"],
  comments: 2,
  updated_at: UPDATED,
  html_url: "https://github.com/acme/saale/issues/4",
};

const PULL = {
  number: 9,
  title: "Guard the session",
  state: "open",
  body: "Fixes it.",
  user: { login: "bob", avatar_url: "https://avatars.githubusercontent.com/u/2?v=4" },
  labels: [],
  draft: true,
  updated_at: UPDATED,
  html_url: "https://github.com/acme/saale/pull/9",
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(null);
  mocks.setex.mockResolvedValue("OK");
  mocks.commandEnv.mockResolvedValue({});
  mocks.userEnv.mockResolvedValue({});
  mocks.envVar.mockResolvedValue(null);
  mocks.cliToken.mockResolvedValue(null);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function answerUrls(answers: Record<string, unknown>) {
  fetchMock.mockImplementation((url: string) => {
    const match = Object.keys(answers).find((part) => url.includes(part));
    if (!match) return Promise.reject(new Error(`unexpected url ${url}`));
    return Promise.resolve(json(answers[match]));
  });
}

describe("listRepoThreads", () => {
  it("keeps pull requests out of the issues list and names their state", async () => {
    answerUrls({
      "/issues?": [ISSUE, { ...PULL, pull_request: { url: "x" }, comments: 3 }],
      "/pulls?": [PULL],
    });

    const list = await listRepoThreads(USER, REPO);

    expect(list.issues).toHaveLength(1);
    expect(list.issues[0]).toMatchObject({
      number: 4,
      kind: "issue",
      title: "Crash on save",
      author: "ann",
      labels: ["bug", "upload"],
      commentCount: 2,
      updatedAt: "2026-01-02T00:00:00.000Z",
      url: "https://github.com/acme/saale/issues/4",
    });
    expect(list.pullRequests).toHaveLength(1);
    expect(list.pullRequests[0]).toMatchObject({
      number: 9,
      kind: "pr",
      draft: true,
      state: "open",
      commentCount: 3,
    });
  });

  it("reads a merged pull request as merged", async () => {
    answerUrls({ "/issues?": [], "/pulls?": [{ ...PULL, state: "closed", merged_at: UPDATED }] });

    const list = await listRepoThreads(USER, REPO);

    expect(list.pullRequests[0]?.state).toBe("merged");
  });

  it("cuts a body nobody needs in full", async () => {
    answerUrls({ "/issues?": [{ ...ISSUE, body: "x".repeat(30_000) }], "/pulls?": [] });

    const list = await listRepoThreads(USER, REPO);

    expect(list.issues[0]?.body.length).toBeLessThan(13_000);
    expect(list.issues[0]?.body.endsWith("…")).toBe(true);
  });

  it("sends the account's token when it has one, and caches the answer", async () => {
    mocks.commandEnv.mockResolvedValue({ GH_TOKEN: "ghs_test" });
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    await listRepoThreads(USER, REPO);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghs_test");
    expect(mocks.setex).toHaveBeenCalledWith(
      expect.stringContaining(`${USER}:issues:acme/saale:open`),
      60,
      expect.any(String),
    );
  });

  it("falls back to the account's GH_TOKEN variable and caches longer without one", async () => {
    mocks.envVar.mockResolvedValue("ghp_own");
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    await listRepoThreads(USER, REPO);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghp_own");

    vi.clearAllMocks();
    mocks.get.mockResolvedValue(null);
    mocks.setex.mockResolvedValue("OK");
    mocks.commandEnv.mockResolvedValue({});
    mocks.userEnv.mockResolvedValue({});
    mocks.envVar.mockResolvedValue(null);
    mocks.cliToken.mockResolvedValue(null);
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    await listRepoThreads(USER, REPO);
    expect(mocks.setex).toHaveBeenCalledWith(
      expect.stringContaining(`${USER}:issues:acme/saale:open`),
      300,
      expect.any(String),
    );
  });

  it("reads a private repository with the workspace's gh login token", async () => {
    mocks.cliToken.mockResolvedValue("gho_cli_login");
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    await listRepoThreads(USER, REPO);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer gho_cli_login");
    expect(mocks.setex).toHaveBeenCalledWith(
      expect.stringContaining(`${USER}:issues:acme/saale:open`),
      60,
      expect.any(String),
    );
  });

  it("uses the app's user token when the account connected through the app", async () => {
    mocks.userEnv.mockResolvedValue({ GH_TOKEN: "ghu_app_user" });
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    await listRepoThreads(USER, REPO);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghu_app_user");
    expect(mocks.cliToken).not.toHaveBeenCalled();
  });

  it("shares one read between views asking at the same time", async () => {
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    const [first, second] = await Promise.all([
      listRepoThreads(USER, REPO),
      listRepoThreads(USER, REPO),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second).toEqual(first);
  });

  it("refuses an answer that is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));

    const error = await listRepoThreads(USER, REPO).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(GithubRepoError);
    expect((error as GithubRepoError).status).toBe(502);
    expect((error as GithubRepoError).message).toContain("could not be read");
  });

  it("answers from the cache without a request", async () => {
    const cached = { issues: [], pullRequests: [] };
    mocks.get.mockResolvedValue(JSON.stringify(cached));

    await expect(listRepoThreads(USER, REPO)).resolves.toEqual(cached);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the cache on a refresh", async () => {
    mocks.get.mockResolvedValue(JSON.stringify({ issues: [], pullRequests: [] }));
    answerUrls({ "/issues?": [ISSUE], "/pulls?": [] });

    const list = await listRepoThreads(USER, REPO, { refresh: true });

    expect(list.issues).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says when the repository is not public, and when GitHub rate-limits", async () => {
    fetchMock.mockResolvedValue(json({ message: "Not Found" }, 404));
    await expect(listRepoThreads(USER, REPO)).rejects.toMatchObject({
      name: "GithubRepoError",
      status: 404,
      message: expect.stringContaining("could not read this repository"),
    });

    fetchMock.mockResolvedValue(
      json({ message: "API rate limit" }, 403, { "x-ratelimit-remaining": "0" }),
    );
    const limited = await listRepoThreads(USER, REPO).catch((err: unknown) => err);
    expect(limited).toBeInstanceOf(GithubRepoError);
    expect((limited as GithubRepoError).status).toBe(429);
  });

  it("asks with the state it was given", async () => {
    answerUrls({ "/issues?": [], "/pulls?": [] });

    await listRepoThreads(USER, REPO, { state: "all" });

    for (const [url] of fetchMock.mock.calls as [string][]) {
      expect(url).toContain("state=all");
    }
  });
});

describe("getRepoThread", () => {
  it("reads an issue with its comments", async () => {
    answerUrls({
      "/issues/4/comments": [
        {
          id: 10,
          user: { login: "bob", avatar_url: "https://avatars.githubusercontent.com/u/2?v=4" },
          body: "Also on Windows.",
          created_at: UPDATED,
        },
      ],
      "/issues/4": ISSUE,
    });

    const thread = await getRepoThread(USER, REPO, "issue", 4);

    expect(thread.number).toBe(4);
    expect(thread.body).toBe("It crashes.");
    expect(thread.comments).toEqual([
      {
        id: "10",
        author: "bob",
        avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4",
        body: "Also on Windows.",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
  });

  it("says when GitHub has no such thread", async () => {
    fetchMock.mockResolvedValue(json({ message: "Not Found" }, 404));

    const error = await getRepoThread(USER, REPO, "issue", 999).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(GithubRepoError);
    expect((error as GithubRepoError).status).toBe(404);
    expect((error as GithubRepoError).message).toBe(
      "GitHub could not find that issue or pull request.",
    );
  });

  it("reads a pull request from the pulls endpoint", async () => {
    answerUrls({
      "/issues/9/comments": [
        { id: 1, user: { login: "bob" }, body: "Review note.", created_at: UPDATED },
      ],
      "/pulls/9": PULL,
    });

    const thread = await getRepoThread(USER, REPO, "pr", 9);

    expect(thread.kind).toBe("pr");
    expect(thread.draft).toBe(true);
    expect(thread.commentCount).toBe(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/pulls/9"))).toBe(true);
  });
});
