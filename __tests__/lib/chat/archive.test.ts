import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Moving chats into the archive and back.
 *
 * The two rules worth pinning: a project chat's checkout is removed exactly as a
 * delete would remove it, and a chat that cannot come back says so instead of
 * coming back without a checkout.
 */

const {
  mockFindFirst,
  mockUpdateMany,
  mockTransaction,
  mockRemoveWorktree,
  mockLoadCheckout,
  mockStopProcesses,
  mockSweepOrphans,
} = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockUpdateMany: vi.fn<(args: { where: Record<string, unknown> }) => Promise<{ count: number }>>(
    async () => ({ count: 1 }),
  ),
  mockTransaction: vi.fn(async (operations: unknown[]) => operations),
  mockRemoveWorktree: vi.fn(),
  mockLoadCheckout: vi.fn(),
  mockStopProcesses: vi.fn(),
  mockSweepOrphans: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findFirst: mockFindFirst, updateMany: mockUpdateMany },
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/coder/worktree-removal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/coder/worktree-removal")>(
    "@/lib/coder/worktree-removal",
  );
  return { ...actual, removeChatWorktree: mockRemoveWorktree };
});

vi.mock("@/lib/coder/checkout", () => ({ loadChatCheckout: mockLoadCheckout }));
vi.mock("@/lib/coder/processes", () => ({ stopChatProcesses: mockStopProcesses }));
vi.mock("@/lib/coder/process-sweep", () => ({ sweepUserOrphanProcesses: mockSweepOrphans }));

import { CoderCleanupError } from "@/lib/coder/worktree-removal";
import { canUnarchive, setChatsArchived, unarchiveChat } from "@/lib/chat/archive";

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockLoadCheckout.mockResolvedValue(null);
  mockSweepOrphans.mockResolvedValue(undefined);
});

describe("canUnarchive", () => {
  it("only lets an ordinary chat come back", () => {
    expect(canUnarchive({ projectId: null })).toBe(true);
    // Its checkout went with the archive.
    expect(canUnarchive({ projectId: "project-1" })).toBe(false);
  });
});

describe("unarchiveChat", () => {
  it("refuses a project chat", async () => {
    mockFindFirst.mockResolvedValue({ projectId: "project-1", archivedAt: new Date() });

    await expect(unarchiveChat("user-1", "chat-1")).rejects.toThrow(/cannot be unarchived/);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("brings an ordinary chat and the chats it started back", async () => {
    mockFindFirst.mockResolvedValue({ projectId: null, archivedAt: new Date() });

    await unarchiveChat("user-1", "chat-1");

    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
    expect(mockUpdateMany.mock.calls[1]![0]).toMatchObject({
      where: { parentSessionId: "chat-1", userId: "user-1" },
      data: { archivedAt: null },
    });
  });

  it("does nothing to a chat that was never archived", async () => {
    mockFindFirst.mockResolvedValue({ projectId: null, archivedAt: null });

    await unarchiveChat("user-1", "chat-1");

    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("setChatsArchived", () => {
  it("archives an ordinary chat without touching a checkout", async () => {
    mockFindFirst.mockResolvedValue({ projectId: null, archivedAt: null });

    const result = await setChatsArchived("user-1", ["chat-1"], true);

    expect(result.archived).toEqual(["chat-1"]);
    expect(mockRemoveWorktree).not.toHaveBeenCalled();
  });

  it("removes a project chat's checkout before archiving it", async () => {
    mockFindFirst.mockResolvedValue({ projectId: "project-1", archivedAt: null });
    mockRemoveWorktree.mockResolvedValue({ path: "worktrees/p/c-1", removed: true });

    await setChatsArchived("user-1", ["chat-1"], true);

    expect(mockRemoveWorktree).toHaveBeenCalledWith("user-1", "chat-1", false);
    expect(mockUpdateMany).toHaveBeenCalled();
  });

  it("keeps the chat whole when the checkout refuses, and carries on with the rest", async () => {
    mockFindFirst
      .mockResolvedValueOnce({ projectId: "project-1", archivedAt: null })
      .mockResolvedValueOnce({ projectId: null, archivedAt: null });
    const refusal = new CoderCleanupError(
      "The branch has commits that exist nowhere else",
      409,
      "worktree-kept",
    );
    mockRemoveWorktree.mockRejectedValue(refusal);

    const result = await setChatsArchived("user-1", ["chat-1", "chat-2"], true);

    expect(result.archived).toEqual(["chat-2"]);
    expect(result.failed).toEqual([
      {
        sessionId: "chat-1",
        error: "The branch has commits that exist nowhere else",
        code: "worktree-kept",
      },
    ]);
    // The refused chat was never marked.
    const marked = mockUpdateMany.mock.calls.filter(
      ([args]) => (args as { where: { id?: string } }).where.id === "chat-1",
    );
    expect(marked).toHaveLength(0);
  });

  it("reports a chat that is not the user's instead of skipping it", async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await setChatsArchived("user-1", ["chat-9"], true);

    expect(result.archived).toEqual([]);
    expect(result.failed[0]?.error).toBe("Chat not found");
  });
});
