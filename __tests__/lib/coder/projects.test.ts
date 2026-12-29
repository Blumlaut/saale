import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Projects are a repo in the user's workspace plus a row.
 *
 * Git runs in the container, so the module is mocked here and the tests assert
 * what the app asks git to do, in which directory, and what the row looks like
 * when git refuses. A clone that fails must leave nothing behind: no row, no
 * half-project in the list.
 */

const {
  mockUserFindUnique,
  mockProjectFindMany,
  mockProjectFindFirst,
  mockProjectCreate,
  mockProjectAggregate,
  mockProjectUpdate,
  mockTransaction,
  mockSessionFindMany,
  mockSessionSeenFindMany,
  mockPinFindMany,
  mockMessageGroupBy,
  mockUserFindMany,
  mockGetActiveSessions,
  mockInitRepo,
  mockCloneRepo,
  mockRunGit,
  mockRefSha,
  mockWriteWorkspaceFile,
  mockEnsureWorkspaceDirectory,
  mockEnsureGitconfig,
  GitError,
} = vi.hoisted(() => {
  class GitError extends Error {
    readonly args: readonly string[];
    readonly result: { stdout: string; stderr: string; exitCode: number };

    constructor(
      message: string,
      args: readonly string[] = [],
      result: { stdout: string; stderr: string; exitCode: number } = {
        stdout: "",
        stderr: "",
        exitCode: 1,
      },
    ) {
      super(message);
      this.name = "GitError";
      this.args = args;
      this.result = result;
    }
  }

  return {
    mockUserFindUnique: vi.fn(),
    mockProjectFindMany: vi.fn(),
    mockProjectFindFirst: vi.fn(),
    mockProjectCreate: vi.fn(),
    mockProjectAggregate: vi.fn(),
    mockProjectUpdate: vi.fn(),
    mockTransaction: vi.fn(),
    mockSessionFindMany: vi.fn(),
    mockSessionSeenFindMany: vi.fn(),
    mockPinFindMany: vi.fn(),
    mockMessageGroupBy: vi.fn(),
    mockUserFindMany: vi.fn(),
    mockGetActiveSessions: vi.fn(),
    mockInitRepo: vi.fn(),
    mockCloneRepo: vi.fn(),
    mockRunGit: vi.fn(),
    mockRefSha: vi.fn(),
    mockWriteWorkspaceFile: vi.fn(),
    mockEnsureWorkspaceDirectory: vi.fn(),
    mockEnsureGitconfig: vi.fn(),
    GitError,
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mockTransaction,
    user: { findUnique: mockUserFindUnique, findMany: mockUserFindMany },
    coderProject: {
      findMany: mockProjectFindMany,
      findFirst: mockProjectFindFirst,
      aggregate: mockProjectAggregate,
      create: mockProjectCreate,
      update: mockProjectUpdate,
    },
    chatSession: { findMany: mockSessionFindMany },
    chatSessionSeen: { findMany: mockSessionSeenFindMany },
    chatSessionPin: { findMany: mockPinFindMany },
    chatMessage: { groupBy: mockMessageGroupBy },
  },
}));

vi.mock("@/lib/notifications/notify", () => ({ notifyUser: vi.fn() }));
vi.mock("@/lib/redis", () => ({ getActiveSessions: mockGetActiveSessions }));

vi.mock("@/lib/coder/git", () => ({
  GitError,
  initRepo: mockInitRepo,
  cloneRepo: mockCloneRepo,
  runGit: mockRunGit,
  refSha: mockRefSha,
}));

vi.mock("@/lib/coder/gitconfig", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/coder/gitconfig")>()),
  ensureGitconfig: mockEnsureGitconfig,
}));

vi.mock("@/lib/sandbox/workspace", () => ({
  userWorkspacePath: (userId: string) => `/workspaces/user-${userId}`,
  writeWorkspaceFile: mockWriteWorkspaceFile,
  ensureWorkspaceDirectory: mockEnsureWorkspaceDirectory,
  writeOwned: vi.fn(),
}));

import {
  generatingProjectIds,
  CHATS_PER_PROJECT,
  CoderProjectError,
  DEFAULT_GITIGNORE,
  createProject,
  getProject,
  listProjects,
  listSharedProjects,
  reorderProjects,
  serializeProjectList,
  sharedGenerating,
} from "@/lib/coder/projects";

const USER = "user-1";
const NOW = new Date("2026-01-01T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockUserFindUnique.mockResolvedValue({
    name: "Ada Lovelace",
    username: "ada",
    email: "ada@example.com",
  });
  mockProjectFindMany.mockResolvedValue([]);
  mockSessionFindMany.mockResolvedValue([]);
  mockSessionSeenFindMany.mockResolvedValue([]);
  mockPinFindMany.mockResolvedValue([]);
  mockMessageGroupBy.mockResolvedValue([]);
  mockUserFindMany.mockResolvedValue([]);
  mockGetActiveSessions.mockResolvedValue(new Set());
  mockEnsureGitconfig.mockResolvedValue(`/workspaces/user-${USER}/.gitconfig`);
  mockInitRepo.mockResolvedValue(undefined);
  mockCloneRepo.mockResolvedValue(undefined);
  mockRunGit.mockResolvedValue({ stdout: "main\n", stderr: "", exitCode: 0 });
  mockRefSha.mockResolvedValue("sha-main");
  mockWriteWorkspaceFile.mockResolvedValue("unused");
  mockEnsureWorkspaceDirectory.mockResolvedValue("unused");
  mockProjectCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "project-1", createdAt: NOW, updatedAt: NOW, ...data }),
  );
  mockProjectAggregate.mockResolvedValue({ _min: { order: null } });
  mockProjectUpdate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...data }),
  );
  mockTransaction.mockImplementation((operations: Promise<unknown>[]) => Promise.all(operations));
});

describe("createProject: what the setup flow asks", () => {
  it("stores the checkout mode and the setup script it was given", async () => {
    const project = await createProject(USER, {
      name: "Saale Web",
      chatMode: "repo",
      setupScript: "npm ci",
    });

    expect(project.chatMode).toBe("repo");
    expect(project.setupScript).toBe("npm ci");
  });

  it("records a documents project as one shared folder", async () => {
    const project = await createProject(USER, {
      name: "2026 reviews",
      kind: "docs",
      // A worktree per chat would hide the others' edits from a folder the
      // project is meant to share.
      chatMode: "worktree",
    });

    expect(project.kind).toBe("docs");
    expect(project.chatMode).toBe("repo");
  });

  it("makes a project code when it says nothing about its kind", async () => {
    const project = await createProject(USER, { name: "Saale Web" });

    expect(project.kind).toBe("code");
    expect(project.chatMode).toBe("worktree");
  });

  it("keeps a default branch the repo really has", async () => {
    const project = await createProject(USER, { name: "Saale Web", defaultBranch: "develop" });

    expect(mockRefSha).toHaveBeenCalledWith(USER, "projects/saale-web", "develop");
    expect(project.defaultBranch).toBe("develop");
  });

  it("accepts a branch only the remote has, as a clone leaves the others", async () => {
    mockRefSha.mockImplementation((_user: string, _dir: string, ref: string) =>
      Promise.resolve(ref === "origin/develop" ? "sha-develop" : ""),
    );

    const project = await createProject(USER, { name: "Saale Web", defaultBranch: "develop" });

    expect(project.defaultBranch).toBe("develop");
  });

  it("refuses a default branch the repo does not have", async () => {
    mockRefSha.mockResolvedValue("");

    await expect(
      createProject(USER, { name: "Saale Web", defaultBranch: "develop" }),
    ).rejects.toThrow(/not in this repo/);
    expect(mockProjectCreate).not.toHaveBeenCalled();
  });
});

describe("createProject: init", () => {
  it("inits a repo and stores projects/<slug>", async () => {
    const project = await createProject(USER, { name: "Saale Web" });

    expect(project.slug).toBe("saale-web");
    expect(project.repoPath).toBe("projects/saale-web");
    expect(project.defaultBranch).toBe("main");
    expect(mockInitRepo).toHaveBeenCalledWith(USER, {
      dir: "projects/saale-web",
      defaultBranch: "main",
    });
    expect(mockCloneRepo).not.toHaveBeenCalled();
  });

  it("makes the project directory before git runs in it", async () => {
    await createProject(USER, { name: "saale-web" });

    expect(mockEnsureWorkspaceDirectory).toHaveBeenCalledWith(USER, "projects/saale-web", 0o770);
    expect(mockEnsureWorkspaceDirectory.mock.invocationCallOrder[0]!).toBeLessThan(
      mockInitRepo.mock.invocationCallOrder[0]!,
    );
  });

  it("writes the default .gitignore into the new repo and commits it", async () => {
    await createProject(USER, { name: "saale-web" });

    expect(mockWriteWorkspaceFile).toHaveBeenCalledWith(
      USER,
      "projects/saale-web/.gitignore",
      expect.any(Buffer),
    );
    const written = mockWriteWorkspaceFile.mock.calls[0]![2] as Buffer;
    expect(written.toString("utf8")).toBe(DEFAULT_GITIGNORE);
    expect(DEFAULT_GITIGNORE).toContain("node_modules/");
    expect(DEFAULT_GITIGNORE).toContain(".env.*");
    // Committed, because a worktree branches from a commit and has to carry
    // the ignore file with it.
    expect(mockRunGit).toHaveBeenCalledWith(USER, {
      cwd: "projects/saale-web",
      args: ["add", "--", ".gitignore"],
    });
    expect(mockRunGit).toHaveBeenCalledWith(USER, {
      cwd: "projects/saale-web",
      args: ["commit", "-m", "Add .gitignore"],
    });
  });

  it("writes the git identity before the first git command", async () => {
    await createProject(USER, { name: "saale-web" });

    expect(mockEnsureGitconfig).toHaveBeenCalledWith(USER, {
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
    expect(mockEnsureGitconfig.mock.invocationCallOrder[0]!).toBeLessThan(
      mockInitRepo.mock.invocationCallOrder[0]!,
    );
  });

  it("takes the next free slug when the name is taken", async () => {
    mockProjectFindMany.mockResolvedValue([{ slug: "api" }]);

    const project = await createProject(USER, { name: "api" });

    expect(project.slug).toBe("api-2");
    expect(project.repoPath).toBe("projects/api-2");
    expect(mockInitRepo).toHaveBeenCalledWith(USER, {
      dir: "projects/api-2",
      defaultBranch: "main",
    });
  });

  it("retries with the next slug when a racing create takes it", async () => {
    mockProjectFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ slug: "race" }]);
    mockProjectCreate.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );

    const project = await createProject(USER, { name: "race" });

    expect(project.slug).toBe("race-2");
    // the repo is already on disk under the first slug, so it is not re-created
    expect(project.repoPath).toBe("projects/race");
    expect(mockProjectCreate).toHaveBeenCalledTimes(2);
    expect(mockInitRepo).toHaveBeenCalledTimes(1);
  });

  it("lands the new project above the ones already there", async () => {
    mockProjectFindMany.mockResolvedValue([]);
    mockProjectAggregate.mockResolvedValue({ _min: { order: 7 } });

    const project = await createProject(USER, { name: "Saale Web" });

    expect(project.order).toBe(6);
    expect(mockProjectCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ order: 6 }) }),
    );
  });

  it("takes the top position when there is nothing above it", async () => {
    mockProjectFindMany.mockResolvedValue([]);
    mockProjectAggregate.mockResolvedValue({ _min: { order: null } });

    const project = await createProject(USER, { name: "Saale Web" });

    expect(project.order).toBe(0);
  });

  it("refuses a blank name before touching git", async () => {
    await expect(createProject(USER, { name: "   " })).rejects.toBeInstanceOf(CoderProjectError);
    expect(mockInitRepo).not.toHaveBeenCalled();
    expect(mockProjectCreate).not.toHaveBeenCalled();
  });
});

describe("createProject: clone", () => {
  it("clones and records the branch the repo was checked out on", async () => {
    mockRunGit.mockResolvedValue({ stdout: "develop\n", stderr: "", exitCode: 0 });

    const project = await createProject(USER, {
      name: "acme-api",
      cloneUrl: "https://github.com/acme/api.git",
    });

    expect(mockCloneRepo).toHaveBeenCalledWith(USER, {
      dir: "projects/acme-api",
      url: "https://github.com/acme/api.git",
    });
    expect(mockRunGit).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({
        cwd: "projects/acme-api",
        args: ["symbolic-ref", "--short", "HEAD"],
      }),
    );
    expect(project.defaultBranch).toBe("develop");
    expect(project.originUrl).toBe("https://github.com/acme/api.git");
    // a clone already has whatever the repo tracks; no .gitignore is added
    expect(mockWriteWorkspaceFile).not.toHaveBeenCalled();
    expect(mockInitRepo).not.toHaveBeenCalled();
  });

  it("falls back to main when the clone is on a detached HEAD", async () => {
    mockRunGit.mockResolvedValue({ stdout: "", stderr: "", exitCode: 1 });

    const project = await createProject(USER, {
      name: "acme",
      cloneUrl: "git@github.com:acme/api.git",
    });

    expect(project.defaultBranch).toBe("main");
    expect(mockCloneRepo).toHaveBeenCalledWith(USER, {
      dir: "projects/acme",
      url: "git@github.com:acme/api.git",
    });
  });

  it("surfaces git's message and creates no row when the clone fails", async () => {
    mockCloneRepo.mockRejectedValue(
      new GitError(
        "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      ),
    );

    const error = await createProject(USER, {
      name: "private",
      cloneUrl: "https://github.com/acme/private.git",
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(CoderProjectError);
    expect((error as CoderProjectError).status).toBe(502);
    expect((error as CoderProjectError).message).toMatch(/could not read Username/);
    expect(mockProjectCreate).not.toHaveBeenCalled();
    expect(mockWriteWorkspaceFile).not.toHaveBeenCalled();
  });

  it("refuses a clone URL carrying whitespace", async () => {
    await expect(
      createProject(USER, { name: "x", cloneUrl: "https://github.com/a b.git" }),
    ).rejects.toBeInstanceOf(CoderProjectError);
    expect(mockCloneRepo).not.toHaveBeenCalled();
  });
});

describe("listProjects", () => {
  const CHAT = {
    id: "c1",
    userId: USER,
    createdById: null,
    title: "Fix the build",
    lastActivityAt: NOW,
    lastSeenAt: new Date("2025-12-31T00:00:00.000Z"),
    pinned: true,
    origin: "user",
    deletingAt: null,
    archivingAt: null,
    coderWorktree: { path: "worktrees/one/c1", branch: "wt/c1", status: "active" },
  };

  it("scopes by user, counts active worktrees and carries the latest chats", async () => {
    mockProjectFindMany.mockResolvedValue([
      {
        id: "p1",
        userId: USER,
        name: "One",
        slug: "one",
        repoPath: "projects/one",
        defaultBranch: "main",
        chatMode: "worktree",
        updatedAt: NOW,
        worktrees: [{ id: "w1" }, { id: "w2" }],
        _count: { chats: 3 },
        chats: [CHAT],
      },
      {
        id: "p2",
        userId: USER,
        name: "Two",
        slug: "two",
        repoPath: "projects/two",
        defaultBranch: "trunk",
        chatMode: "repo",
        updatedAt: NOW,
        worktrees: [],
        _count: { chats: 0 },
        chats: [],
      },
    ]);
    // Two of the project's chats are unread: the folded one and one the fold
    // does not carry.
    mockSessionFindMany.mockImplementation(
      async (args: { where?: { pins?: unknown } } | undefined) =>
        args?.where?.pins
          ? [{ ...CHAT, projectId: "p1" }]
          : [
              {
                id: "c1",
                userId: USER,
                projectId: "p1",
                lastActivityAt: NOW,
                lastSeenAt: new Date("2025-12-31T00:00:00.000Z"),
              },
              { id: "c2", userId: USER, projectId: "p1", lastActivityAt: NOW, lastSeenAt: null },
            ],
    );
    mockMessageGroupBy.mockResolvedValue([
      { sessionId: "c1", senderId: "user-2", _max: { createdAt: NOW } },
    ]);
    mockUserFindMany.mockResolvedValue([
      { id: "user-2", name: "Grace Hopper", username: "grace", image: null },
    ]);

    const projects = await listProjects(USER);

    const args = mockProjectFindMany.mock.calls[0]![0] as {
      where: { userId: string };
      orderBy: Array<{ order?: string; updatedAt?: string }>;
      select: {
        worktrees: { where: { status: string } };
        _count: { select: { chats: { where: { parentSessionId: null; archivedAt: null } } } };
        chats: {
          where: { parentSessionId: null; archivedAt: null };
          take: number;
          orderBy: Array<Record<string, string>>;
        };
      };
    };
    expect(args.where).toEqual({ userId: USER });
    expect(args.orderBy).toEqual([{ order: "asc" }, { updatedAt: "desc" }]);
    expect(args.select.worktrees.where).toEqual({ status: "active" });
    // The fold: a few by newest activity; the viewer's pins merge in after.
    expect(args.select.chats.take).toBe(CHATS_PER_PROJECT);
    expect(args.select.chats.orderBy).toEqual([{ lastActivityAt: "desc" }]);
    // A subchat belongs to the chat that started it, and an archived one sits
    // behind the archive's fold, so neither the fold nor the count carries either.
    expect(args.select.chats.where).toEqual({
      parentSessionId: null,
      archivedAt: null,
      origin: { not: "triage" },
    });
    expect(args.select._count.select.chats.where).toEqual({
      parentSessionId: null,
      archivedAt: null,
      origin: { not: "triage" },
    });
    // The row's dot counts unread chats over all of them, not just the fold.
    expect(mockSessionFindMany).toHaveBeenCalledWith({
      where: {
        projectId: { in: ["p1", "p2"] },
        parentSessionId: null,
        archivedAt: null,
        origin: { not: "triage" },
      },
      select: { id: true, userId: true, projectId: true, lastActivityAt: true, lastSeenAt: true },
    });

    expect(projects).toEqual([
      {
        id: "p1",
        name: "One",
        slug: "one",
        repoPath: "projects/one",
        defaultBranch: "main",
        kind: "code",
        chatMode: "worktree",
        isOwner: true,
        worktreeCount: 2,
        chatCount: 3,
        unreadChatCount: 2,
        lastActivityAt: NOW,
        chats: [
          {
            id: "c1",
            title: "Fix the build",
            lastActivityAt: NOW,
            // Activity after the last seen: the row wears a dot.
            unread: true,
            pinned: true,
            origin: "user",
            deleting: false,
            archiving: false,
            worktree: { path: "worktrees/one/c1", branch: "wt/c1", status: "active" },
            pullRequest: null,
            participants: [{ id: "user-2", name: "Grace Hopper", image: null }],
            // The owner opened it, so it is theirs to rename or delete.
            canManage: true,
          },
        ],
      },
      {
        id: "p2",
        name: "Two",
        slug: "two",
        repoPath: "projects/two",
        defaultBranch: "trunk",
        kind: "code",
        chatMode: "repo",
        isOwner: true,
        worktreeCount: 0,
        chatCount: 0,
        unreadChatCount: 0,
        lastActivityAt: null,
        chats: [],
      },
    ]);
  });

  it("leaves the projects where the query sorts them", async () => {
    mockProjectFindMany.mockResolvedValue([
      {
        id: "fresh",
        userId: USER,
        name: "fresh",
        slug: "fresh",
        repoPath: "projects/fresh",
        defaultBranch: "main",
        chatMode: "worktree",
        updatedAt: NOW,
        worktrees: [],
        _count: { chats: 0 },
        chats: [],
      },
      {
        id: "busy",
        userId: USER,
        name: "busy",
        slug: "busy",
        repoPath: "projects/busy",
        defaultBranch: "main",
        chatMode: "worktree",
        updatedAt: NOW,
        worktrees: [],
        _count: { chats: 2 },
        chats: [],
      },
    ]);

    const projects = await listProjects(USER);

    // The order the query produced (manual, smallest first) is the order the
    // row shows: no rule pushes an empty project below the rest.
    expect(projects.map((entry) => entry.id)).toEqual(["fresh", "busy"]);
  });
});

describe("listSharedProjects", () => {
  const OWNER = { id: "owner-1", name: "Ada Lovelace", username: "ada", image: null };

  function sharedProject(overrides: Record<string, unknown> = {}) {
    return {
      id: "p1",
      userId: OWNER.id,
      name: "Shared",
      slug: "shared",
      repoPath: "projects/shared",
      defaultBranch: "main",
      chatMode: "worktree",
      kind: "code",
      updatedAt: new Date("2025-12-20T00:00:00.000Z"),
      user: OWNER,
      worktrees: [{ id: "w1" }, { id: "w2" }],
      _count: { chats: 2 },
      chats: [],
      ...overrides,
    };
  }

  function sharedChat(overrides: Record<string, unknown> = {}) {
    return {
      id: "c1",
      userId: OWNER.id,
      createdById: null,
      title: "Fix the build",
      lastActivityAt: NOW,
      lastSeenAt: null,
      pinned: false,
      origin: "user",
      deletingAt: null,
      archivingAt: null,
      coderWorktree: null,
      ...overrides,
    };
  }

  it("lists the projects shared with the viewer, naming the owner", async () => {
    mockProjectFindMany.mockResolvedValue([sharedProject({ chats: [sharedChat()] })]);
    mockSessionFindMany.mockImplementation(
      async (args: { where?: { pins?: unknown } } | undefined) =>
        args?.where?.pins
          ? []
          : [
              {
                id: "c1",
                userId: OWNER.id,
                projectId: "p1",
                lastActivityAt: NOW,
                lastSeenAt: null,
              },
            ],
    );

    const projects = await listSharedProjects(USER);

    expect(mockProjectFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { members: { some: { userId: USER } } } }),
    );
    expect(projects).toEqual([
      {
        id: "p1",
        name: "Shared",
        slug: "shared",
        repoPath: "projects/shared",
        defaultBranch: "main",
        kind: "code",
        chatMode: "worktree",
        isOwner: false,
        ownerId: OWNER.id,
        ownerName: "Ada Lovelace",
        worktreeCount: 2,
        chatCount: 2,
        // Nobody has seen it: the viewer's own read mark decides.
        unreadChatCount: 1,
        lastActivityAt: NOW,
        chats: [
          {
            id: "c1",
            title: "Fix the build",
            lastActivityAt: NOW,
            unread: true,
            pinned: false,
            origin: "user",
            deleting: false,
            archiving: false,
            worktree: null,
            pullRequest: null,
            participants: [],
            // The owner opened it, so a member cannot rename or delete it.
            canManage: false,
          },
        ],
      },
    ]);
  });

  it("lets the member who opened a chat manage it, and reads their own marks", async () => {
    mockProjectFindMany.mockResolvedValue([
      sharedProject({
        chats: [
          sharedChat({ id: "mine", createdById: USER }),
          sharedChat({ id: "theirs", createdById: "user-3" }),
        ],
      }),
    ]);
    mockSessionFindMany.mockImplementation(
      async (args: { where?: { pins?: unknown } } | undefined) =>
        args?.where?.pins
          ? []
          : [
              {
                id: "mine",
                userId: OWNER.id,
                projectId: "p1",
                lastActivityAt: NOW,
                lastSeenAt: null,
              },
              {
                id: "theirs",
                userId: OWNER.id,
                projectId: "p1",
                lastActivityAt: NOW,
                lastSeenAt: null,
              },
            ],
    );
    // The viewer has the project open, so both chats read.
    mockSessionSeenFindMany.mockResolvedValue([
      { sessionId: "mine", lastSeenAt: NOW },
      { sessionId: "theirs", lastSeenAt: NOW },
    ]);

    const projects = await listSharedProjects(USER);

    expect(mockSessionSeenFindMany).toHaveBeenCalledWith({
      where: { userId: USER, sessionId: { in: ["mine", "theirs"] } },
      select: { sessionId: true, lastSeenAt: true },
    });
    expect(projects[0]?.unreadChatCount).toBe(0);
    expect(projects[0]?.chats.map((chat) => [chat.id, chat.unread, chat.canManage])).toEqual([
      ["mine", false, true],
      ["theirs", false, false],
    ]);
  });

  it("folds in a chat the viewer pinned even when it is older than the latest chats", async () => {
    const old = new Date("2025-12-01T00:00:00.000Z");
    const fresh = sharedChat({ id: "fresh", title: "Fresh chat", lastActivityAt: NOW });
    const pinned = sharedChat({ id: "old", title: "Old pinned", lastActivityAt: old });
    mockProjectFindMany.mockResolvedValue([sharedProject({ chats: [fresh] })]);
    mockSessionFindMany.mockImplementation(
      async (args: { where?: { pins?: unknown } } | undefined) =>
        args?.where?.pins
          ? [{ ...pinned, projectId: "p1" }]
          : [
              {
                id: "fresh",
                userId: OWNER.id,
                projectId: "p1",
                lastActivityAt: NOW,
                lastSeenAt: null,
              },
            ],
    );

    const projects = await listSharedProjects(USER);

    expect(projects[0]?.chats.map((chat) => [chat.id, chat.pinned])).toEqual([
      ["old", true],
      ["fresh", false],
    ]);
  });

  it("orders the list by where work happened last", async () => {
    const earlier = new Date("2025-12-01T00:00:00.000Z");
    const later = new Date("2025-12-31T00:00:00.000Z");
    mockProjectFindMany.mockResolvedValue([
      // Updated most recently, but its last chat was a month ago.
      sharedProject({
        id: "quiet",
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
        chats: [sharedChat({ id: "q1", lastActivityAt: earlier })],
      }),
      sharedProject({
        id: "busy",
        updatedAt: earlier,
        chats: [sharedChat({ id: "b1", lastActivityAt: later })],
      }),
    ]);
    mockSessionFindMany.mockImplementation(
      async (args: { where?: { pins?: unknown } } | undefined) =>
        args?.where?.pins
          ? []
          : [
              {
                id: "q1",
                userId: OWNER.id,
                projectId: "quiet",
                lastActivityAt: earlier,
                lastSeenAt: null,
              },
              {
                id: "b1",
                userId: OWNER.id,
                projectId: "busy",
                lastActivityAt: later,
                lastSeenAt: null,
              },
            ],
    );

    const projects = await listSharedProjects(USER);

    expect(projects.map((project) => project.id)).toEqual(["busy", "quiet"]);
  });
});

describe("sharedGenerating", () => {
  it("asks each owner once for the chats they are running", async () => {
    mockGetActiveSessions.mockImplementation(async (ownerId: string) =>
      ownerId === "owner-1" ? new Set(["c1"]) : new Set(),
    );
    mockSessionFindMany.mockResolvedValue([{ projectId: "p1" }]);

    const result = await sharedGenerating([
      { ownerId: "owner-1" },
      { ownerId: "owner-1" },
      { ownerId: "owner-2" },
    ]);

    expect(mockGetActiveSessions).toHaveBeenCalledTimes(2);
    expect(mockSessionFindMany).toHaveBeenCalledWith({
      where: { userId: "owner-1", id: { in: ["c1"] }, origin: { not: "triage" } },
      select: { projectId: true },
    });
    expect(result.generating).toEqual(new Set(["c1"]));
    expect(result.generatingProjects).toEqual(new Set(["p1"]));
  });
});

describe("reorderProjects", () => {
  it("writes the positions the drag produced", async () => {
    mockProjectFindMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);

    await reorderProjects(USER, ["c", "a", "b"]);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockProjectUpdate).toHaveBeenCalledTimes(3);
    expect(mockProjectUpdate).toHaveBeenCalledWith({
      where: { id: "c" },
      data: { order: 0 },
    });
    expect(mockProjectUpdate).toHaveBeenCalledWith({
      where: { id: "a" },
      data: { order: 1 },
    });
    expect(mockProjectUpdate).toHaveBeenCalledWith({
      where: { id: "b" },
      data: { order: 2 },
    });
  });

  it("refuses a stale view: unknown ids, a missing id or a duplicate", async () => {
    mockProjectFindMany.mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "c" }]);

    await expect(reorderProjects(USER, ["c", "a", "unknown"])).rejects.toThrow(/every project id/);
    await expect(reorderProjects(USER, ["c", "a"])).rejects.toThrow(/every project id/);
    await expect(reorderProjects(USER, ["c", "a", "a"])).rejects.toThrow(/every project id/);
    expect(mockProjectUpdate).not.toHaveBeenCalled();
  });

  it("does nothing when the user has no projects", async () => {
    mockProjectFindMany.mockResolvedValue([]);

    await expect(reorderProjects(USER, [])).resolves.toBeUndefined();
    expect(mockProjectUpdate).not.toHaveBeenCalled();
  });
});

describe("getProject", () => {
  it("returns null for a project of another user", async () => {
    mockProjectFindFirst.mockResolvedValue(null);

    expect(await getProject(USER, "someone-elses")).toBeNull();
    // Readable to the owner and to a member, and nobody else.
    expect(mockProjectFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "someone-elses",
          OR: [{ userId: USER }, { members: { some: { userId: USER } } }],
        },
      }),
    );
  });

  it("reads a shared project as its member, without owner rights", async () => {
    mockProjectFindFirst.mockResolvedValue({
      id: "p1",
      userId: "owner-1",
      name: "Shared",
      slug: "shared",
      repoPath: "projects/shared",
      originUrl: null,
      defaultBranch: "main",
      kind: "code",
      chatMode: "worktree",
      envFiles: JSON.stringify([{ path: ".env", content: "SECRET=owner" }]),
      setupScript: "npm install",
      toolConfig: { email: true },
      triageEnabled: true,
      triageModel: "openai:gpt-6",
      triageTimeoutMinutes: 20,
      triageLabels: ["bug"],
      chats: [],
    });

    const project = await getProject(USER, "p1");

    expect(project?.isOwner).toBe(false);
    expect(project?.envFiles).toEqual([]);
    expect(project?.setupScript).toBeNull();
    expect(project?.toolConfig).toEqual({});
    expect(project?.triageEnabled).toBe(false);
    expect(project?.triageModel).toBeNull();
    expect(project?.triageLabels).toEqual([]);
  });

  it("leaves the subchats out of a project's chats", async () => {
    mockProjectFindFirst.mockResolvedValue({
      id: "p1",
      userId: USER,
      name: "One",
      slug: "one",
      repoPath: "projects/one",
      originUrl: null,
      defaultBranch: "main",
      kind: "code",
      chatMode: "worktree",
      envFiles: null,
      setupScript: null,
      toolConfig: null,
      triageEnabled: false,
      triageModel: null,
      triageTimeoutMinutes: 15,
      triageLabels: [],
      chats: [],
    });

    await getProject(USER, "p1");

    // The access check answers who the project belongs to; the read is theirs.
    expect(mockProjectFindFirst.mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        where: { id: "p1", OR: [{ userId: USER }, { members: { some: { userId: USER } } }] },
      }),
    );
    const args = mockProjectFindFirst.mock.calls.at(-1)![0] as {
      where: { id: string; userId: string };
      select: { chats: { where: { parentSessionId: null; archivedAt: null } } };
    };
    expect(args.where).toEqual({ id: "p1", userId: USER });
    expect(args.select.chats.where).toEqual({
      parentSessionId: null,
      archivedAt: null,
      origin: { not: "triage" },
    });
  });

  it("maps each chat with its worktree state", async () => {
    mockProjectFindFirst.mockResolvedValue({
      id: "p1",
      userId: USER,
      name: "One",
      slug: "one",
      repoPath: "projects/one",
      originUrl: "https://github.com/acme/one.git",
      defaultBranch: "main",
      kind: "code",
      chatMode: "worktree",
      envFiles: null,
      setupScript: null,
      toolConfig: null,
      triageEnabled: false,
      triageModel: null,
      triageTimeoutMinutes: 15,
      triageLabels: [],
      chats: [
        {
          id: "c1",
          userId: USER,
          createdById: null,
          title: "Fix the build",
          lastActivityAt: NOW,
          lastSeenAt: null,
          prCheckedAt: null,
          deletingAt: null,
          archivingAt: null,
          deleteError: null,
          deleteErrorCode: null,
          archiveError: null,
          archiveErrorCode: null,
          coderWorktree: { path: "worktrees/one/c-abc", branch: "wt/c-abc", status: "active" },
        },
        {
          id: "c2",
          userId: USER,
          createdById: null,
          title: "New Chat",
          lastActivityAt: NOW,
          lastSeenAt: NOW,
          prCheckedAt: null,
          deletingAt: null,
          archivingAt: null,
          deleteError: null,
          deleteErrorCode: null,
          archiveError: null,
          archiveErrorCode: null,
          coderWorktree: null,
        },
      ],
    });

    const project = await getProject(USER, "p1");

    expect(project).not.toBeNull();
    expect(project?.originUrl).toBe("https://github.com/acme/one.git");
    expect(project?.chats).toEqual([
      {
        id: "c1",
        title: "Fix the build",
        lastActivityAt: NOW,
        // Never seen, so every activity is unread.
        unread: true,
        pinned: false,
        deleting: false,
        archiving: false,
        deleteError: null,
        deleteErrorCode: null,
        archiveError: null,
        archiveErrorCode: null,
        worktree: { path: "worktrees/one/c-abc", branch: "wt/c-abc", status: "active" },
        pullRequest: null,
        pullRequestCheckedAt: null,
        participants: [],
        canManage: true,
      },
      {
        id: "c2",
        title: "New Chat",
        lastActivityAt: NOW,
        // Seen at the same moment as the activity: read.
        unread: false,
        pinned: false,
        deleting: false,
        archiving: false,
        deleteError: null,
        deleteErrorCode: null,
        archiveError: null,
        archiveErrorCode: null,
        worktree: null,
        pullRequest: null,
        pullRequestCheckedAt: null,
        participants: [],
        canManage: true,
      },
    ]);
  });

  it("carries the pull request the forge last answered with", async () => {
    const checkedAt = new Date("2026-10-30T10:00:00.000Z");
    mockProjectFindFirst.mockResolvedValue({
      id: "p1",
      userId: USER,
      name: "One",
      slug: "one",
      repoPath: "projects/one",
      originUrl: null,
      defaultBranch: "main",
      kind: "code",
      chatMode: "worktree",
      envFiles: null,
      setupScript: null,
      toolConfig: null,
      triageEnabled: false,
      triageModel: null,
      triageTimeoutMinutes: 15,
      triageLabels: [],
      chats: [
        {
          id: "c1",
          userId: USER,
          createdById: null,
          title: "Fix the build",
          lastActivityAt: NOW,
          lastSeenAt: NOW,
          pinned: false,
          origin: "user",
          prNumber: 128,
          prState: "MERGED",
          prDraft: false,
          prUrl: "https://github.com/acme/one/pull/128",
          prCheckedAt: checkedAt,
          coderWorktree: null,
        },
        {
          id: "c2",
          userId: USER,
          createdById: null,
          title: "Never asked about",
          lastActivityAt: NOW,
          lastSeenAt: NOW,
          pinned: false,
          origin: "user",
          prNumber: 7,
          prState: "OPEN",
          prDraft: false,
          prUrl: null,
          prCheckedAt: null,
          coderWorktree: null,
        },
      ],
    });

    const project = await getProject(USER, "p1");

    expect(project?.chats[0]?.pullRequest).toEqual({
      number: 128,
      state: "MERGED",
      draft: false,
      url: "https://github.com/acme/one/pull/128",
      checkedAt: checkedAt.toISOString(),
    });
    // A state nobody checked is not a state the page can claim.
    expect(project?.chats[1]?.pullRequest).toBeNull();
  });
});

describe("serializeProjectList", () => {
  it("carries each folded chat, with the branch and whether it is generating", () => {
    const body = serializeProjectList(
      [
        {
          id: "p1",
          name: "One",
          slug: "one",
          repoPath: "projects/one",
          defaultBranch: "main",
          kind: "code",
          chatMode: "worktree",
          isOwner: true,
          worktreeCount: 1,
          chatCount: 4,
          unreadChatCount: 1,
          lastActivityAt: NOW,
          chats: [
            {
              id: "c1",
              title: "Fix the build",
              lastActivityAt: NOW,
              unread: true,
              pinned: false,
              origin: "watcher",
              deleting: false,
              archiving: false,
              deleteError: null,
              deleteErrorCode: null,
              archiveError: null,
              archiveErrorCode: null,
              participants: [{ id: "user-2", name: "Grace Hopper", image: null }],
              canManage: true,
              worktree: { path: "worktrees/one/c1", branch: "wt/c1", status: "active" },
              pullRequest: null,
              pullRequestCheckedAt: null,
            },
          ],
        },
      ],
      new Set(["c1"]),
    );

    expect(body.sharedProjects).toEqual([]);
    expect(body.projects[0]).toMatchObject({ isOwner: true });
    expect(body.projects[0]!.chats).toEqual([
      {
        id: "c1",
        title: "Fix the build",
        lastActivityAt: NOW.toISOString(),
        unread: true,
        pinned: false,
        isGenerating: true,
        origin: "watcher",
        deleting: false,
        archiving: false,
        deleteError: null,
        deleteErrorCode: null,
        archiveError: null,
        archiveErrorCode: null,
        participants: [{ id: "user-2", name: "Grace Hopper", image: null }],
        canManage: true,
        worktree: { path: "worktrees/one/c1", branch: "wt/c1", status: "active" },
        pullRequest: null,
      },
    ]);
  });

  it("lists shared projects beside the owned ones, naming the owner", () => {
    const shared = {
      id: "p2",
      name: "Shared",
      slug: "shared",
      repoPath: "projects/shared",
      defaultBranch: "main",
      kind: "code" as const,
      chatMode: "repo" as const,
      isOwner: false,
      ownerId: "owner-1",
      ownerName: "Ada Lovelace",
      worktreeCount: 0,
      chatCount: 1,
      unreadChatCount: 1,
      lastActivityAt: NOW,
      chats: [],
    };

    const body = serializeProjectList([], new Set(), new Set(["p2"]), [shared]);

    expect(body.projects).toEqual([]);
    expect(body.sharedProjects).toEqual([
      {
        id: "p2",
        name: "Shared",
        slug: "shared",
        repoPath: "projects/shared",
        defaultBranch: "main",
        kind: "code",
        chatMode: "repo",
        isOwner: false,
        ownerName: "Ada Lovelace",
        worktreeCount: 0,
        chatCount: 1,
        unreadChatCount: 1,
        isGenerating: true,
        lastActivityAt: NOW.toISOString(),
        chats: [],
      },
    ]);
  });
});

describe("generatingProjectIds", () => {
  it("leaves hidden triage chats out of the project spinner", async () => {
    mockSessionFindMany.mockResolvedValue([{ projectId: "p1" }]);

    const ids = await generatingProjectIds(USER, new Set(["s1"]));

    expect(mockSessionFindMany).toHaveBeenCalledWith({
      where: { userId: USER, id: { in: ["s1"] }, origin: { not: "triage" } },
      select: { projectId: true },
    });
    expect(ids).toEqual(new Set(["p1"]));
  });
});
