import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * What a delete of a coder chat's checkout is allowed to throw away.
 *
 * The decision is asked twice: once before the chat is marked (so the box can
 * ask while the chat is still whole) and again by the removal itself. Both go
 * through the same rules, and every refusal carries the code that a confirmed
 * retry overrides.
 */

const state = {
  session: { projectId: "project-1" as string | null } as { projectId: string | null } | null,
  project: { repoPath: "projects/saale" } as { repoPath: string } | null,
  worktree: { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" } as {
    path: string;
    branch: string;
    status: string;
  } | null,
  repoExists: true,
  checkoutExists: true,
  /** Answers the next reads of the worktree row, for a row that changes under us. */
  worktreeQueue: [] as Array<{
    path: string;
    branch: string;
    status: string;
    removingAt?: Date | null;
  }>,
  /** Answers the next claims of the removal lease; 0 means another pass holds it. */
  claimResults: [] as number[],
  /** Every write to the worktree row, in order. */
  worktreeWrites: [] as Array<{ op: string; args: unknown }>,
};

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findFirst: async () => state.session },
    coderProject: { findFirst: async () => state.project },
    coderWorktree: {
      findUnique: async () => {
        const row = state.worktreeQueue.shift() ?? state.worktree;
        return row ? { removingAt: null, ...row } : null;
      },
      update: async (args: unknown) => {
        state.worktreeWrites.push({ op: "update", args });
        return {};
      },
      updateMany: async (args: unknown) => {
        state.worktreeWrites.push({ op: "updateMany", args });
        return { count: state.claimResults.shift() ?? 1 };
      },
    },
  },
}));

const mockBranch = vi.fn();
const mockDirt = vi.fn();
const mockPushed = vi.fn();
const mockRemoveWorktree = vi.fn();
const mockDeleteBranch = vi.fn();
const mockDeleteDirectory = vi.fn();

vi.mock("@/lib/coder/git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/coder/git")>();
  return {
    ...actual,
    readCheckoutBranch: (...args: unknown[]) => mockBranch(...args),
    readCheckoutDirt: (...args: unknown[]) => mockDirt(...args),
    isBranchPushed: (...args: unknown[]) => mockPushed(...args),
    removeWorktree: (...args: unknown[]) => mockRemoveWorktree(...args),
    deleteBranch: (...args: unknown[]) => mockDeleteBranch(...args),
    deleteWorktreeDirectory: (...args: unknown[]) => mockDeleteDirectory(...args),
  };
});

vi.mock("@/lib/coder/paths", () => ({
  workspaceDirectoryExists: async (_userId: string, dir: string) =>
    dir === "projects/saale" ? state.repoExists : state.checkoutExists,
  resolveCoderPath: (_userId: string, dir: string) => `/w/user/worktrees/${dir}`,
}));

const mockStopChatProcesses = vi.fn();
vi.mock("@/lib/coder/processes", () => ({
  stopChatProcesses: (...args: unknown[]) => mockStopChatProcesses(...args),
}));

const mockLoadCheckout = vi.fn();
vi.mock("@/lib/coder/checkout", () => ({
  loadChatCheckout: (...args: unknown[]) => mockLoadCheckout(...args),
}));

vi.mock("@/lib/pi/agent-pool", () => ({
  getPoolKey: (userId: string, sessionId: string) => `${userId}:${sessionId}`,
  get: () => null,
  remove: async () => {},
}));

import {
  refuseChatWorktreeDelete,
  releaseChatCheckout,
  removeChatWorktree,
  CoderCleanupError,
} from "@/lib/coder/worktree-removal";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";
import {
  ARCHIVE_TIMEOUT_MS,
  CleanupTimeoutError,
  startCleanupBudget,
} from "@/lib/coder/cleanup-budget";

const USER = "user-1";
const CHAT = "chat-1";

/** The refusal a plain delete would throw, if any. */
async function refusal(): Promise<CoderCleanupError | null> {
  try {
    await refuseChatWorktreeDelete(USER, CHAT);
    return null;
  } catch (err) {
    if (err instanceof CoderCleanupError) return err;
    throw err;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  state.session = { projectId: "project-1" };
  state.project = { repoPath: "projects/saale" };
  state.worktree = { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" };
  state.repoExists = true;
  state.checkoutExists = true;
  state.worktreeQueue = [];
  state.claimResults = [];
  state.worktreeWrites = [];
  mockBranch.mockResolvedValue({ readable: true, branch: "wt/c-1" });
  mockDirt.mockResolvedValue({ clean: true, paths: [] });
  mockPushed.mockResolvedValue(true);
  mockRemoveWorktree.mockResolvedValue(undefined);
  mockDeleteBranch.mockResolvedValue(undefined);
  mockDeleteDirectory.mockResolvedValue(undefined);
  mockStopChatProcesses.mockResolvedValue(undefined);
  mockLoadCheckout.mockResolvedValue(null);
});

describe("releaseChatCheckout", () => {
  it("takes the worktree away and stops what ran in it", async () => {
    await releaseChatCheckout(USER, CHAT);

    expect(mockRemoveWorktree).toHaveBeenCalled();
    expect(mockStopChatProcesses).toHaveBeenCalledWith(USER, CHAT, {
      ownCheckout: "/w/user/worktrees/worktrees/saale/c-1",
    });
  });

  it("stops only this chat's commands in a checkout its siblings share", async () => {
    state.worktree = null;
    mockLoadCheckout.mockResolvedValue({
      path: "projects/saale",
      branch: "main",
      baseSha: "",
      mode: "repo",
    });

    await releaseChatCheckout(USER, CHAT);

    expect(mockStopChatProcesses).toHaveBeenCalledWith(USER, CHAT, {});
  });

  it("does nothing for a chat with no checkout at all", async () => {
    state.worktree = null;

    await releaseChatCheckout(USER, CHAT);

    expect(mockStopChatProcesses).not.toHaveBeenCalled();
  });

  it("refuses a checkout holding work the user did not agree to lose", async () => {
    mockDirt.mockResolvedValue({ clean: false, paths: ["src/a.ts"] });

    await expect(releaseChatCheckout(USER, CHAT)).rejects.toBeInstanceOf(CoderCleanupError);
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });
});

describe("archive budget", () => {
  it("gives every git step what is left of the one deadline", async () => {
    const budget = { secondsLeft: () => 123 };

    await refuseChatWorktreeDelete(USER, CHAT, budget);

    expect(mockBranch).toHaveBeenCalledWith(USER, "worktrees/saale/c-1", 123);
    expect(mockPushed).toHaveBeenCalledWith(USER, "projects/saale", "wt/c-1", 123);
    expect(mockDirt).toHaveBeenCalledWith(
      USER,
      "worktrees/saale/c-1",
      [".tmp", "next-env.d.ts"],
      123,
    );
  });

  it("hands the same deadline to the removal and the sweeps", async () => {
    const budget = { secondsLeft: () => 42 };

    await releaseChatCheckout(USER, CHAT, false, budget);

    expect(mockStopChatProcesses).toHaveBeenCalledWith(USER, CHAT, {
      ownCheckout: "/w/user/worktrees/worktrees/saale/c-1",
      timeoutSeconds: 42,
    });
    expect(mockRemoveWorktree).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ timeoutSeconds: 42 }),
    );
    expect(mockDeleteBranch).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({ timeoutSeconds: 42 }),
    );
  });

  it("stops before touching the checkout once the deadline has passed", async () => {
    const budget = startCleanupBudget(0);

    await expect(releaseChatCheckout(USER, CHAT, false, budget)).rejects.toBeInstanceOf(
      CleanupTimeoutError,
    );
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
    expect(mockStopChatProcesses).not.toHaveBeenCalled();
  });

  it("calls a git command that ran out of time a timeout, not a refusal", async () => {
    let expired = false;
    const budget = {
      secondsLeft: () => {
        if (expired) throw new CleanupTimeoutError(ARCHIVE_TIMEOUT_MS);
        return 60;
      },
    };
    mockDirt.mockImplementationOnce(async () => {
      expired = true;
      throw new Error("timed out after 60s");
    });

    await expect(removeChatWorktree(USER, CHAT, false, budget)).rejects.toBeInstanceOf(
      CleanupTimeoutError,
    );
  });
});

describe("refuseChatWorktreeDelete", () => {
  it("lets a clean, pushed checkout go without a word", async () => {
    expect(await refusal()).toBeNull();
  });

  it("keeps a branch holding commits nothing else has", async () => {
    mockPushed.mockResolvedValue(false);

    const err = await refusal();

    expect(err?.code).toBe(WORKTREE_KEPT_CODE);
    expect(err?.message).toContain("wt/c-1");
    expect(err?.message).toContain("has not been pushed yet");
    // Reading every file of the checkout is the slow question, and the branch
    // already answered.
    expect(mockDirt).not.toHaveBeenCalled();
  });

  it("asks about the branch the checkout was switched to as well", async () => {
    mockBranch.mockResolvedValue({ readable: true, branch: "wt/reviewed" });
    mockPushed.mockImplementation(async (_user: string, _repo: string, branch: string) => {
      return branch !== "wt/reviewed";
    });

    const err = await refusal();

    expect(err?.code).toBe(WORKTREE_KEPT_CODE);
    expect(err?.message).toContain("wt/reviewed");
  });

  it("keeps uncommitted changes and names them", async () => {
    mockDirt.mockResolvedValue({ clean: false, paths: ["src/a.ts", "src/b.ts", "docs/c.md"] });

    const err = await refusal();

    expect(err?.code).toBe(WORKTREE_KEPT_CODE);
    expect(err?.message).toContain("not been saved yet");
    expect(err?.message).toContain("src/a.ts, src/b.ts, docs/c.md");
  });

  it("caps the named changes so the message stays readable", async () => {
    const paths = Array.from({ length: 8 }, (_, index) => `src/f${index}.ts`);
    mockDirt.mockResolvedValue({ clean: false, paths });

    const err = await refusal();

    expect(err?.message).toContain("src/f4.ts and 3 more");
    expect(err?.message).not.toContain("src/f5.ts");
  });

  it("leaves the regenerated paths out of the git question", async () => {
    expect(await refusal()).toBeNull();

    expect(mockDirt).toHaveBeenCalledWith(USER, "worktrees/saale/c-1", [".tmp", "next-env.d.ts"]);
  });

  it("keeps a checkout git no longer knows, whose files are all that is left", async () => {
    mockBranch.mockResolvedValue({ readable: false, branch: "" });

    const err = await refusal();

    expect(err?.code).toBe(WORKTREE_KEPT_CODE);
    expect(err?.message).toContain("no longer connected to the project");
  });

  it("keeps the checkout when its repo is gone", async () => {
    state.repoExists = false;

    const err = await refusal();

    expect(err?.code).toBe(WORKTREE_KEPT_CODE);
    expect(err?.message).toContain("The files in this chat may be the only copy");
  });

  it("has nothing to ask about a normal chat", async () => {
    state.session = { projectId: null };

    expect(await refusal()).toBeNull();
    expect(mockBranch).not.toHaveBeenCalled();
  });

  it("has nothing to ask about a chat whose checkout is already gone", async () => {
    state.worktree = { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "removed" };

    expect(await refusal()).toBeNull();
  });
});

describe("removeChatWorktree", () => {
  it("refuses before stopping anything the chat left running", async () => {
    mockDirt.mockResolvedValue({ clean: false, paths: ["src/a.ts"] });

    await expect(removeChatWorktree(USER, CHAT)).rejects.toThrow(/not been saved yet/);
    // Nothing was killed for a delete that did not happen.
    expect(mockStopChatProcesses).not.toHaveBeenCalled();
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });

  it("takes a confirmed checkout away without asking what it holds", async () => {
    await removeChatWorktree(USER, CHAT, true);

    expect(mockDirt).not.toHaveBeenCalled();
  });

  it("removes a checkout git does not know once the user confirmed", async () => {
    mockBranch.mockResolvedValue({ readable: false, branch: "" });

    const result = await removeChatWorktree(USER, CHAT, true);

    expect(result).toEqual({ path: "worktrees/saale/c-1", removed: true });
    // git cannot remove what it does not manage, so the directory goes itself.
    expect(mockRemoveWorktree).toHaveBeenCalledWith(USER, {
      repoDir: "projects/saale",
      dir: "worktrees/saale/c-1",
      force: true,
    });
  });

  it("stops what the chat left running in a checkout that is already gone", async () => {
    state.checkoutExists = false;

    const result = await removeChatWorktree(USER, CHAT, true);

    expect(result).toEqual({ path: "worktrees/saale/c-1", removed: true });
    // The directory is gone; a dev server started before it went is not.
    expect(mockStopChatProcesses).toHaveBeenCalledWith(USER, CHAT, {
      ownCheckout: "/w/user/worktrees/worktrees/saale/c-1",
    });
    expect(mockDeleteDirectory).not.toHaveBeenCalled();
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });

  it("removes the directory outright when the repo is gone and the user confirmed", async () => {
    state.repoExists = false;

    await removeChatWorktree(USER, CHAT, true);

    expect(mockDeleteDirectory).toHaveBeenCalledWith(USER, "worktrees/saale/c-1");
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });

  it("books the removal before a single file goes", async () => {
    const before = Date.now();

    await removeChatWorktree(USER, CHAT);

    expect(state.worktreeWrites).toEqual([
      {
        op: "updateMany",
        args: {
          where: {
            sessionId: CHAT,
            OR: [
              { status: "active" },
              { status: "removing", removingAt: null },
              { status: "removing", removingAt: { lt: expect.any(Date) } },
            ],
          },
          data: { status: "removing", removingAt: expect.any(Date) },
        },
      },
      {
        op: "update",
        args: {
          where: { sessionId: CHAT },
          data: { status: "removed", removedAt: expect.any(Date), removingAt: null },
        },
      },
    ]);
    const write = state.worktreeWrites[0]?.args as { data: { removingAt: Date } };
    expect(write.data.removingAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("leaves the row marked as removing while the checkout is still there", async () => {
    mockRemoveWorktree.mockRejectedValueOnce(new Error("the sandbox went away"));

    await expect(removeChatWorktree(USER, CHAT)).rejects.toThrow(/sandbox went away/);
    expect(state.worktreeWrites.map((write) => write.op)).toEqual(["updateMany"]);
  });

  it("books a checkout another pass finished while this one waited its turn", async () => {
    state.worktreeQueue = [
      { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" },
      { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "removed" },
    ];

    const result = await removeChatWorktree(USER, CHAT);

    expect(result).toEqual({ path: "worktrees/saale/c-1", removed: true });
    // The directory is already gone, so nothing is asked or deleted again.
    expect(mockDirt).not.toHaveBeenCalled();
    expect(mockStopChatProcesses).not.toHaveBeenCalled();
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });

  it("finishes a removal another pass started while this one waited its turn", async () => {
    state.worktreeQueue = [
      { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" },
      { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "removing" },
    ];

    const result = await removeChatWorktree(USER, CHAT);

    expect(result.removed).toBe(true);
    expect(mockDirt).not.toHaveBeenCalled();
    expect(mockRemoveWorktree).toHaveBeenCalledWith(USER, expect.objectContaining({ force: true }));
  });
});

describe("a removal that was cut short", () => {
  beforeEach(() => {
    state.worktree = { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "removing" };
    mockDirt.mockResolvedValue({ clean: false, paths: ["src/a.ts", "src/b.ts"] });
    mockPushed.mockResolvedValue(false);
  });

  it("asks nothing before finishing it", async () => {
    expect(await refusal()).toBeNull();

    expect(mockBranch).not.toHaveBeenCalled();
    expect(mockPushed).not.toHaveBeenCalled();
    expect(mockDirt).not.toHaveBeenCalled();
  });

  it("finishes the checkout instead of refusing the files it is missing", async () => {
    const result = await removeChatWorktree(USER, CHAT);

    expect(result).toEqual({ path: "worktrees/saale/c-1", removed: true });
    // git's own dirty check is skipped: the missing files are the first
    // attempt's deletion.
    expect(mockRemoveWorktree).toHaveBeenCalledWith(USER, {
      repoDir: "projects/saale",
      dir: "worktrees/saale/c-1",
      force: true,
    });
  });

  it("marks the row removed once the half-there checkout is gone", async () => {
    await removeChatWorktree(USER, CHAT);

    expect(state.worktreeWrites).toContainEqual({
      op: "update",
      args: {
        where: { sessionId: CHAT },
        data: { status: "removed", removedAt: expect.any(Date), removingAt: null },
      },
    });
  });
});

describe("a removal another pass holds", () => {
  const ACTIVE = { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" };

  it("waits for it and books the chat removed when that pass finishes", async () => {
    state.worktreeQueue = [
      ACTIVE,
      { ...ACTIVE, status: "removing", removingAt: new Date() },
      { ...ACTIVE, status: "removed" },
    ];
    // The claim is held by the other pass.
    state.claimResults = [0];

    const result = await removeChatWorktree(USER, CHAT);

    expect(result).toEqual({ path: "worktrees/saale/c-1", removed: true });
    expect(mockDirt).not.toHaveBeenCalled();
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
    expect(mockStopChatProcesses).not.toHaveBeenCalled();
  });

  it("takes over a removal whose lease ran out", async () => {
    const stale = new Date(Date.now() - 5 * 60_000);
    state.worktreeQueue = [
      ACTIVE,
      { ...ACTIVE, status: "removing", removingAt: stale },
      { ...ACTIVE, status: "removing", removingAt: stale },
    ];
    state.claimResults = [0, 1];

    const result = await removeChatWorktree(USER, CHAT);

    expect(result.removed).toBe(true);
    // The checkout is half gone, so git's own dirty check is skipped.
    expect(mockRemoveWorktree).toHaveBeenCalledWith(USER, expect.objectContaining({ force: true }));
  });
});

describe("a removal that took the checkout over", () => {
  it("answers no refusal for the files it is deleting", async () => {
    const active = { path: "worktrees/saale/c-1", branch: "wt/c-1", status: "active" };
    mockDirt.mockResolvedValue({ clean: false, paths: ["src/a.ts"] });
    // The row turns over between reading the checkout and asking git about it.
    state.worktreeQueue = [active, { ...active, status: "removing" }];

    expect(await refusal()).toBeNull();
    expect(mockDirt).toHaveBeenCalled();
  });
});
