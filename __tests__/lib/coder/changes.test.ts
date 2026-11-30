import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the right-hand panel reads.
 *
 * The status, the counts and the log come from the same git the model commits
 * with, and a chat whose worktree has not been built is an empty panel rather
 * than a failure.
 */

const mocks = vi.hoisted(() => ({
  findSession: vi.fn(),
  readStatus: vi.fn(),
  readNumstat: vi.fn(),
  readLog: vi.fn(),
  readFileDiff: vi.fn(),
  readWorktreeFile: vi.fn(),
  readRemotes: vi.fn(),
  readStashCount: vi.fn(),
  readUnpushedShas: vi.fn(),
  directoryExists: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { chatSession: { findFirst: mocks.findSession } },
}));

vi.mock("@/lib/coder/paths", () => ({
  workspaceDirectoryExists: mocks.directoryExists,
}));

vi.mock("@/lib/coder/git", () => ({
  readStatus: mocks.readStatus,
  readNumstat: mocks.readNumstat,
  readLog: mocks.readLog,
  readFileDiff: mocks.readFileDiff,
  readWorktreeFile: mocks.readWorktreeFile,
  readRemotes: mocks.readRemotes,
  readStashCount: mocks.readStashCount,
  readUnpushedShas: mocks.readUnpushedShas,
}));

import { assertRepoRelativePath, loadSessionDiff, loadSessionState } from "@/lib/coder/changes";

const USER = "user-1";
const SESSION = "chat-1";

function session(
  worktree: { status: string } | null,
  chatMode = "worktree",
  deletingAt: Date | null = null,
) {
  return {
    id: SESSION,
    projectId: "project-1",
    deletingAt,
    project: {
      id: "project-1",
      name: "saale",
      slug: "saale",
      repoPath: "projects/saale",
      chatMode,
    },
    coderWorktree: worktree
      ? { path: "worktrees/saale/c-1a2b3c4d", branch: "wt/c-1a2b3c4d", baseSha: "abc", ...worktree }
      : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findSession.mockResolvedValue(session({ status: "active" }));
  mocks.readStatus.mockResolvedValue({
    branch: "wt/c-1a2b3c4d",
    upstream: "",
    ahead: 0,
    behind: 0,
    head: "abc",
    files: [
      { path: "src/app.ts", originalPath: null, index: "M", worktree: " " },
      { path: "notes.md", originalPath: null, index: " ", worktree: "M" },
      { path: "new.txt", originalPath: null, index: "?", worktree: "?" },
      { path: "renamed.txt", originalPath: "old.txt", index: "R", worktree: " " },
    ],
  });
  mocks.readNumstat.mockResolvedValue([
    { path: "src/app.ts", added: 12, deleted: 3 },
    { path: "notes.md", added: 1, deleted: 0 },
    { path: "renamed.txt", added: 0, deleted: 0, originalPath: "old.txt" },
  ]);
  mocks.readLog.mockResolvedValue([
    {
      sha: "abc",
      shortSha: "abc",
      subject: "add a thing",
      date: "2026-01-01",
      author: "Ada",
      refs: [],
    },
  ]);
  mocks.readWorktreeFile.mockResolvedValue(null);
  mocks.readRemotes.mockResolvedValue([{ name: "origin", url: "git@github.com:acme/saale.git" }]);
  mocks.readStashCount.mockResolvedValue(0);
  mocks.readUnpushedShas.mockResolvedValue(new Set<string>());
  mocks.directoryExists.mockResolvedValue(true);
});

describe("loadSessionState", () => {
  it("reads a subagent's changes out of the checkout it works in", async () => {
    // The child has no worktree of its own, so the panel has to follow the row
    // back to the chat that built one.
    mocks.findSession
      .mockResolvedValueOnce({ parentSessionId: "chat-parent" })
      .mockResolvedValue(session({ status: "active" }));

    const state = await loadSessionState(USER, "chat-child");

    expect(state?.branch).toBe("wt/c-1a2b3c4d");
    expect(mocks.findSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: "chat-parent", userId: USER, projectId: { not: null } },
      }),
    );
  });

  it("merges the changed paths with their line counts", async () => {
    const state = await loadSessionState(USER, SESSION);

    expect(state?.branch).toBe("wt/c-1a2b3c4d");
    expect(state?.changes).toEqual([
      {
        path: "src/app.ts",
        originalPath: null,
        added: 12,
        deleted: 3,
        staged: true,
        unstaged: false,
        untracked: false,
        conflicted: false,
      },
      {
        path: "notes.md",
        originalPath: null,
        added: 1,
        deleted: 0,
        staged: false,
        unstaged: true,
        untracked: false,
        conflicted: false,
      },
      {
        path: "new.txt",
        originalPath: null,
        added: null,
        deleted: null,
        staged: false,
        unstaged: false,
        untracked: true,
        conflicted: false,
      },
      {
        path: "renamed.txt",
        originalPath: "old.txt",
        added: 0,
        deleted: 0,
        staged: true,
        unstaged: false,
        untracked: false,
        conflicted: false,
      },
    ]);
    expect(state?.commits).toHaveLength(1);
    expect(state?.remotes).toEqual([{ name: "origin", url: "git@github.com:acme/saale.git" }]);
  });

  it("reads one commit more than asked, to know whether there is older history", async () => {
    mocks.readLog.mockImplementation((_user: string, _dir: string, limit: number) =>
      Promise.resolve(
        Array.from({ length: limit }, (_, index) => ({
          sha: `sha-${index}`,
          shortSha: `sha-${index}`.slice(0, 7),
          subject: `commit ${index}`,
          date: "2026-01-01",
          author: "Ada",
          refs: [],
        })),
      ),
    );

    const state = await loadSessionState(USER, SESSION, { commitLimit: 3 });

    expect(mocks.readLog).toHaveBeenCalledWith(USER, "worktrees/saale/c-1a2b3c4d", 4);
    expect(state?.commits).toHaveLength(3);
    expect(state?.commitsTruncated).toBe(true);
  });

  it("marks the commits the upstream does not have as local", async () => {
    mocks.readStatus.mockResolvedValue({
      branch: "wt/c-1a2b3c4d",
      upstream: "origin/main",
      ahead: 1,
      behind: 0,
      head: "abc",
      files: [],
    });
    mocks.readLog.mockResolvedValue([
      {
        sha: "local-1",
        shortSha: "local-1",
        subject: "not pushed",
        date: "2026-01-02",
        author: "Ada",
        refs: [],
      },
      {
        sha: "abc",
        shortSha: "abc",
        subject: "on the remote",
        date: "2026-01-01",
        author: "Ada",
        refs: [],
      },
    ]);
    mocks.readUnpushedShas.mockResolvedValue(new Set(["local-1"]));

    const state = await loadSessionState(USER, SESSION);

    expect(mocks.readUnpushedShas).toHaveBeenCalledWith(
      USER,
      "worktrees/saale/c-1a2b3c4d",
      "origin/main",
    );
    expect(state?.commits.map((commit) => commit.pushed)).toEqual([false, true]);
  });

  it("leaves the push state unknown for a branch with no upstream", async () => {
    const state = await loadSessionState(USER, SESSION);

    expect(mocks.readUnpushedShas).not.toHaveBeenCalled();
    expect(state?.commits[0]?.pushed).toBeNull();
  });

  it("is an empty panel for a chat whose worktree is not built yet", async () => {
    mocks.findSession.mockResolvedValue(session(null));

    const state = await loadSessionState(USER, SESSION);

    expect(state?.worktree).toBeNull();
    expect(state?.changes).toEqual([]);
    expect(state?.project?.slug).toBe("saale");
    expect(mocks.readStatus).not.toHaveBeenCalled();
  });

  it("is an empty panel for a chat a delete is removing right now", async () => {
    mocks.findSession.mockResolvedValue(session({ status: "active" }, "worktree", new Date()));

    const state = await loadSessionState(USER, SESSION);

    expect(state?.deleting).toBe(true);
    expect(state?.worktree).toBeNull();
    expect(mocks.readStatus).not.toHaveBeenCalled();
  });

  it("is an empty panel for a checkout whose directory went away", async () => {
    mocks.directoryExists.mockResolvedValue(false);

    const state = await loadSessionState(USER, SESSION);

    expect(state?.deleting).toBe(false);
    expect(state?.worktree).toBeNull();
    expect(mocks.readStatus).not.toHaveBeenCalled();
  });

  it("is an empty panel for a worktree a cleanup already removed", async () => {
    mocks.findSession.mockResolvedValue(session({ status: "removed" }));
    expect((await loadSessionState(USER, SESSION))?.worktree).toBeNull();
    expect(mocks.readStatus).not.toHaveBeenCalled();
  });

  it("reads the project's own checkout for a chat that shares it", async () => {
    mocks.findSession.mockResolvedValue(session(null, "repo"));

    const state = await loadSessionState(USER, SESSION);

    expect(state?.worktree).toEqual({
      path: "projects/saale",
      branch: "wt/c-1a2b3c4d",
      baseSha: "",
      mode: "repo",
    });
    expect(mocks.readStatus).toHaveBeenCalledWith(USER, "projects/saale");
  });

  it("is null for another user's chat, so the route can answer 404", async () => {
    mocks.findSession.mockResolvedValue(null);
    expect(await loadSessionState(USER, SESSION)).toBeNull();
  });

  it("runs a script with the package manager the project declares", async () => {
    const packageJson = JSON.stringify({
      packageManager: "pnpm@12.18.0",
      scripts: { dev: "next dev", "dev:web": "vite", lint: "eslint ." },
    });
    mocks.readWorktreeFile.mockImplementation((_user: string, _dir: string, path: string) =>
      Promise.resolve(path === "package.json" ? packageJson : null),
    );

    const state = await loadSessionState(USER, SESSION);

    // Only the scripts that start something, and each under the project's runner.
    expect(state?.scripts).toEqual([
      { name: "dev", command: "next dev", runCommand: "pnpm run dev" },
      { name: "dev:web", command: "vite", runCommand: "pnpm run dev:web" },
    ]);
  });

  it("falls back to npm for a project that names no package manager", async () => {
    const packageJson = JSON.stringify({ scripts: { dev: "next dev" } });
    mocks.readWorktreeFile.mockImplementation((_user: string, _dir: string, path: string) =>
      Promise.resolve(path === "package.json" ? packageJson : null),
    );

    const state = await loadSessionState(USER, SESSION);

    expect(state?.scripts).toEqual([
      { name: "dev", command: "next dev", runCommand: "npm run dev" },
    ]);
  });

  it("refuses a package manager name it does not know", async () => {
    const packageJson = JSON.stringify({
      packageManager: "volt@1.0.0",
      scripts: { dev: "next dev" },
    });
    mocks.readWorktreeFile.mockImplementation((_user: string, _dir: string, path: string) =>
      Promise.resolve(path === "package.json" ? packageJson : null),
    );

    const state = await loadSessionState(USER, SESSION);

    expect(state?.scripts).toEqual([
      { name: "dev", command: "next dev", runCommand: "npm run dev" },
    ]);
  });
});

describe("loadSessionDiff", () => {
  it("diffs an untracked file against nothing", async () => {
    mocks.readFileDiff.mockResolvedValue("+++ b/new.txt\n+hello\n");

    const diff = await loadSessionDiff(USER, SESSION, { path: "new.txt" });

    expect(diff).toContain("+hello");
    expect(mocks.readFileDiff).toHaveBeenCalledWith(USER, {
      dir: "worktrees/saale/c-1a2b3c4d",
      path: "new.txt",
      staged: false,
      untracked: true,
    });
  });

  it("reads a staged change from the index", async () => {
    mocks.readFileDiff.mockResolvedValue("");

    await loadSessionDiff(USER, SESSION, { path: "src/app.ts", staged: true });

    expect(mocks.readFileDiff).toHaveBeenCalledWith(USER, {
      dir: "worktrees/saale/c-1a2b3c4d",
      path: "src/app.ts",
      staged: true,
      untracked: false,
    });
  });

  it("returns null when the chat has no worktree", async () => {
    mocks.findSession.mockResolvedValue(session(null));
    expect(await loadSessionDiff(USER, SESSION, { path: "a.txt" })).toBeNull();
    expect(mocks.readFileDiff).not.toHaveBeenCalled();
  });
});

describe("assertRepoRelativePath", () => {
  it("accepts a nested path", () => {
    expect(assertRepoRelativePath("src/lib/a.ts")).toBe("src/lib/a.ts");
  });

  it("refuses escapes and absolute paths", () => {
    expect(() => assertRepoRelativePath("../secret")).toThrow();
    expect(() => assertRepoRelativePath("/etc/passwd")).toThrow();
    expect(() => assertRepoRelativePath("src/../../etc")).toThrow();
    expect(() => assertRepoRelativePath("")).toThrow();
    expect(() => assertRepoRelativePath("a//b")).toThrow();
    expect(() => assertRepoRelativePath("a/\0b")).toThrow();
  });
});
