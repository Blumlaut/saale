import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitActionRefusedError } from "@/lib/coder/actions";
import {
  createPullRequest,
  parsePullRequest,
  refreshStalePullRequests,
  suggestPullRequestTitle,
  syncPullRequest,
} from "@/lib/coder/pull-request";

/**
 * What `gh pr view --json` answers, and what the app does with it.
 *
 * The badge on the branch is the only thing that says a pull request exists, so
 * a shape gh changes, or a check kind it adds, must not take the badge down.
 * What the forge answered is also what the coder landing page reads, which is
 * why the answer is written down and refreshed only while it can still move.
 */

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(),
  runInWorkspace: vi.fn(),
  runGitAction: vi.fn(),
  loadCoderSession: vi.fn(),
  readLog: vi.fn(),
  // The real module answers `{}` when nothing is configured; the mock must too,
  // or the code under test trips over an undefined env.
  commandEnv: vi.fn(
    async (_actorId: string, _options?: unknown): Promise<Record<string, string>> => ({}),
  ),
  userEnv: vi.fn(async () => ({})),
  sandboxEnv: vi.fn(async (_id: string): Promise<Record<string, string>> => ({})),
}));

vi.mock("@/lib/db", () => ({ prisma: { chatSession: { updateMany: mocks.updateMany } } }));
vi.mock("@/lib/coder/git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/coder/git")>()),
  runInWorkspace: mocks.runInWorkspace,
  readLog: mocks.readLog,
}));
vi.mock("@/lib/coder/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/coder/actions")>()),
  runGitAction: mocks.runGitAction,
}));
vi.mock("@/lib/coder/changes", () => ({ loadCoderSession: mocks.loadCoderSession }));
vi.mock("@/lib/sandbox/env", () => ({ resolveSandboxEnv: mocks.sandboxEnv }));
vi.mock("@/lib/github/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/github/env")>()),
  resolveGithubCommandEnv: mocks.commandEnv,
  resolveGithubUserEnv: mocks.userEnv,
  resolveActorGithubCredential: async (actorId: string) => {
    const ownEnv = await mocks.sandboxEnv(actorId);
    const commandEnv = await mocks.commandEnv(actorId, { ownEnv });
    return { token: commandEnv.GH_TOKEN ?? ownEnv.GH_TOKEN ?? null, ownEnv };
  },
}));

const OPEN_PR = {
  number: 42,
  title: "Add the git actions",
  state: "OPEN",
  url: "https://github.com/acme/saale/pull/42",
  isDraft: false,
  reviewDecision: "APPROVED",
  statusCheckRollup: [
    { __typename: "CheckRun", name: "lint", conclusion: "SUCCESS", status: "COMPLETED" },
    { __typename: "CheckRun", name: "test", conclusion: "FAILURE", status: "COMPLETED" },
    { __typename: "CheckRun", name: "build", conclusion: null, status: "IN_PROGRESS" },
    { __typename: "StatusContext", context: "deploy", state: "SUCCESS" },
  ],
};

describe("parsePullRequest", () => {
  it("reads the badge's numbers, its state and its checks", () => {
    const parsed = parsePullRequest(JSON.stringify(OPEN_PR));

    expect(parsed).toMatchObject({
      number: 42,
      state: "OPEN",
      draft: false,
      reviewDecision: "APPROVED",
      url: "https://github.com/acme/saale/pull/42",
    });
    expect(parsed?.checks).toEqual({
      passed: 2,
      failed: 1,
      pending: 1,
      runs: [
        { name: "lint", outcome: "passed" },
        { name: "test", outcome: "failed" },
        { name: "build", outcome: "pending" },
        { name: "deploy", outcome: "passed" },
      ],
    });
  });

  it("has no check counts when the pull request ran none", () => {
    const parsed = parsePullRequest(JSON.stringify({ ...OPEN_PR, statusCheckRollup: [] }));
    expect(parsed?.checks).toBeNull();
  });

  it("reads a draft", () => {
    expect(parsePullRequest(JSON.stringify({ ...OPEN_PR, isDraft: true }))?.draft).toBe(true);
  });

  it("is null when gh printed something that is not a pull request", () => {
    expect(parsePullRequest("")).toBeNull();
    expect(parsePullRequest("no pull requests found for branch")).toBeNull();
    expect(parsePullRequest(JSON.stringify({ state: "OPEN" }))).toBeNull();
  });
});

describe("syncPullRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.loadCoderSession.mockResolvedValue({
      id: "c1",
      coderWorktree: {
        path: "worktrees/one/c1",
        branch: "wt/c1",
        baseSha: "abc",
        status: "active",
      },
      project: null,
    });
  });

  it("writes what the forge answered onto the chat row", async () => {
    mocks.runInWorkspace.mockResolvedValue({
      stdout: JSON.stringify(OPEN_PR),
      stderr: "",
      exitCode: 0,
    });

    const pullRequest = await syncPullRequest("u1", "c1");

    expect(pullRequest).toMatchObject({ number: 42, state: "OPEN" });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", userId: "u1" },
      data: expect.objectContaining({
        prNumber: 42,
        prState: "OPEN",
        prDraft: false,
        prUrl: "https://github.com/acme/saale/pull/42",
      }),
    });
  });

  it("clears the row when the branch has no pull request any more", async () => {
    mocks.runInWorkspace.mockResolvedValue({
      stdout: "",
      stderr: "no pull requests found for branch wt/c1",
      exitCode: 1,
    });

    expect(await syncPullRequest("u1", "c1")).toBeNull();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", userId: "u1" },
      data: expect.objectContaining({ prNumber: null, prState: null }),
    });
  });

  it("reads the forge with the credential of the account that asked", async () => {
    mocks.commandEnv.mockResolvedValue({ GH_TOKEN: "member-token" });
    mocks.sandboxEnv.mockImplementation(async (id: string) =>
      id === "member-1" ? {} : { GH_TOKEN: "owner-token" },
    );
    mocks.runInWorkspace.mockResolvedValue({
      stdout: JSON.stringify(OPEN_PR),
      stderr: "",
      exitCode: 0,
    });

    await syncPullRequest("owner-1", "c1", "member-1");

    expect(mocks.commandEnv).toHaveBeenCalledWith("member-1", { ownEnv: {} });
    const [, options] = mocks.runInWorkspace.mock.calls[0] as [
      string,
      { env: Record<string, string> },
    ];
    expect(options.env).toEqual({ GH_TOKEN: "member-token" });
    // The answer still lands on the owner's row, which is where the work is.
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "c1", userId: "owner-1" } }),
    );
  });

  it("carries no token and disables the workspace's GitHub readers for a member without a connection", async () => {
    mocks.commandEnv.mockResolvedValue({});
    mocks.sandboxEnv.mockImplementation(async (id: string) =>
      id === "member-1" ? {} : { GH_TOKEN: "owner-token" },
    );
    mocks.runInWorkspace.mockResolvedValue({
      stdout: JSON.stringify(OPEN_PR),
      stderr: "",
      exitCode: 0,
    });

    await syncPullRequest("owner-1", "c1", "member-1");

    const [, options] = mocks.runInWorkspace.mock.calls[0] as [
      string,
      { env: Record<string, string> },
    ];
    expect(options.env.GH_TOKEN).toBeUndefined();
    expect(options.env).toMatchObject({ SAALE_NO_GITHUB_CREDENTIAL: "1" });
  });

  it("writes down that it asked, and keeps what it knew, when nobody answered", async () => {
    mocks.runInWorkspace.mockResolvedValue({
      stdout: "",
      stderr: "dial tcp: lookup api.github.com: no such host",
      exitCode: 1,
    });

    expect(await syncPullRequest("u1", "c1")).toBeNull();
    // Only the timestamp: a forge that is down must not take a badge down.
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", userId: "u1" },
      data: { prCheckedAt: expect.any(Date) },
    });
  });
});

describe("refreshStalePullRequests", () => {
  const longAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  const justNow = new Date().toISOString();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.loadCoderSession.mockResolvedValue({
      id: "c1",
      coderWorktree: {
        path: "worktrees/one/c1",
        branch: "wt/c1",
        baseSha: "abc",
        status: "active",
      },
      project: null,
    });
    mocks.runInWorkspace.mockResolvedValue({
      stdout: JSON.stringify(OPEN_PR),
      stderr: "",
      exitCode: 0,
    });
  });

  it("asks again about an open pull request the list is about to show stale", async () => {
    await refreshStalePullRequests("u1", [
      { id: "c1", pullRequest: { state: "OPEN" }, pullRequestCheckedAt: new Date(longAgo) },
    ]);

    expect(mocks.runInWorkspace).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
  });

  it("asks about a chat nobody has asked about yet", async () => {
    await refreshStalePullRequests("u1", [
      { id: "c1", pullRequest: null, pullRequestCheckedAt: null },
    ]);

    expect(mocks.runInWorkspace).toHaveBeenCalledTimes(1);
  });

  it("leaves alone what cannot change or was just answered", async () => {
    await refreshStalePullRequests("u1", [
      { id: "c1", pullRequest: { state: "MERGED" }, pullRequestCheckedAt: new Date(longAgo) },
      { id: "c2", pullRequest: { state: "OPEN" }, pullRequestCheckedAt: new Date(justNow) },
      // Asked, and the branch had no pull request.
      { id: "c3", pullRequest: null, pullRequestCheckedAt: new Date(longAgo) },
    ]);

    expect(mocks.runInWorkspace).not.toHaveBeenCalled();
  });
});

/**
 * Who a pull request belongs to.
 *
 * The chat pushes with the narrow installation token, which authenticates the
 * app: a pull request it opens is authored by the app's bot, with the person's
 * name only as a footnote. Opening it is a single call whose author GitHub
 * records, so it has to carry the connected account's own token instead.
 */
describe("createPullRequest", () => {
  const CREATED = "https://github.com/acme/saale/pull/42";

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.loadCoderSession.mockResolvedValue({
      id: "c1",
      coderWorktree: {
        path: "worktrees/one/c1",
        branch: "wt/c1",
        baseSha: "abc",
        status: "active",
      },
      project: null,
    });
    mocks.sandboxEnv.mockResolvedValue({});
    mocks.commandEnv.mockResolvedValue({ GH_TOKEN: "installation-token" });
    mocks.userEnv.mockResolvedValue({ GH_TOKEN: "personal-token" });
    mocks.runGitAction.mockResolvedValue({ output: "" });
  });

  it("pushes the branch before it asks the forge for a pull request", async () => {
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("u1", "c1", { draft: true });

    expect(mocks.runGitAction).toHaveBeenCalledWith("u1", "c1", { action: "push" }, "u1");
    expect(mocks.runGitAction.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runInWorkspace.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("pushes and authors as the member who asked, in the owner's workspace", async () => {
    mocks.sandboxEnv.mockImplementation(async (id: string) =>
      id === "member-1" ? {} : { GH_TOKEN: "owner-token" },
    );
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("owner-1", "c1", { draft: false }, "member-1");

    expect(mocks.runGitAction).toHaveBeenCalledWith(
      "owner-1",
      "c1",
      { action: "push" },
      "member-1",
    );
    expect(mocks.commandEnv).toHaveBeenCalledWith("member-1", { ownEnv: {} });
    expect(mocks.userEnv).toHaveBeenCalledWith("member-1", {});
  });

  it("stops with git's reason when the branch could not be pushed", async () => {
    mocks.runGitAction.mockRejectedValue(
      new GitActionRefusedError("A detached HEAD has no branch to push."),
    );

    await expect(createPullRequest("u1", "c1", { draft: false })).rejects.toThrow(
      "A detached HEAD has no branch to push.",
    );
    expect(mocks.runInWorkspace).not.toHaveBeenCalled();
  });

  it("opens it with the connected account's token, not the installation's", async () => {
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("u1", "c1", { draft: false });

    const create = mocks.runInWorkspace.mock.calls[0]?.[1] as { env: Record<string, string> };
    expect(create.env.GH_TOKEN).toBe("personal-token");
  });

  it("keeps what the workspace granted when no authorization answers", async () => {
    mocks.userEnv.mockResolvedValue({});
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("u1", "c1", { draft: false });

    const create = mocks.runInWorkspace.mock.calls[0]?.[1] as { env: Record<string, string> };
    expect(create.env.GH_TOKEN).toBe("installation-token");
  });

  it("opens it with the dialog's title and body instead of --fill", async () => {
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("u1", "c1", {
      draft: false,
      title: "Add the git actions",
      body: "## Changes\n- actions",
    });

    const create = mocks.runInWorkspace.mock.calls[0]?.[1] as { command: string };
    expect(create.command).toContain("--title");
    expect(create.command).toContain("--body");
    expect(create.command).not.toContain("--fill");
  });

  it("passes an empty body with a title, so gh does not prompt for one", async () => {
    mocks.runInWorkspace
      .mockResolvedValueOnce({ stdout: `${CREATED}\n`, stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: JSON.stringify(OPEN_PR), stderr: "", exitCode: 0 });

    await createPullRequest("u1", "c1", { draft: false, title: "Add the git actions" });

    const create = mocks.runInWorkspace.mock.calls[0]?.[1] as { command: string };
    expect(create.command).toContain("--title");
    expect(create.command).toContain("--body");
    expect(create.command).not.toContain("--fill");
  });

  it("says what gh said when the pull request could not be opened", async () => {
    mocks.runInWorkspace.mockResolvedValueOnce({
      stdout: "",
      stderr: "a pull request for branch wt/c1 already exists",
      exitCode: 1,
    });

    await expect(createPullRequest("u1", "c1", { draft: false })).rejects.toThrow("already exists");
  });
});

/**
 * The title a one-commit branch gets without being asked.
 *
 * The count is the whole decision: one commit and its subject is the title, any
 * other count leaves the title to the user or the draft model.
 */
describe("suggestPullRequestTitle", () => {
  const commit = (sha: string, subject: string) => ({
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    date: "2026-01-01T00:00:00Z",
    author: "e2e",
    refs: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadCoderSession.mockResolvedValue({
      id: "c1",
      coderWorktree: {
        path: "worktrees/one/c1",
        branch: "wt/c1",
        baseSha: "abc",
        status: "active",
      },
      project: null,
    });
  });

  it("takes the subject of the branch's only commit", async () => {
    mocks.readLog.mockResolvedValue([commit("def4567890", "Add the git actions")]);

    expect(await suggestPullRequestTitle("u1", "c1")).toBe("Add the git actions");
    // The range is the branch's own commits, and two is the most that is read.
    expect(mocks.readLog).toHaveBeenCalledWith("u1", "worktrees/one/c1", 2, "abc..HEAD");
  });

  it("has nothing to suggest when the branch carries more than one commit", async () => {
    mocks.readLog.mockResolvedValue([
      commit("def4567890", "Add the git actions"),
      commit("abc1234567", "Wire the badge"),
    ]);

    expect(await suggestPullRequestTitle("u1", "c1")).toBeNull();
  });

  it("has nothing to suggest without a checkout", async () => {
    mocks.loadCoderSession.mockResolvedValue(null);

    expect(await suggestPullRequestTitle("u1", "c1")).toBeNull();
    expect(mocks.readLog).not.toHaveBeenCalled();
  });
});
