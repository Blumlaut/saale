import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Moving chats into the archive and back, one chat at a time.
 *
 * The two rules worth pinning: a project chat's checkout is removed exactly as a
 * delete would remove it, and a chat that cannot come back says so instead of
 * coming back without a checkout. A queued archive is only marked while its
 * mark is still there, so an unarchive can cancel it before it lands.
 */

const {
  mockFindFirst,
  mockUpdateMany,
  mockTransaction,
  mockReleaseCheckout,
  mockResolveChatAccess,
} = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockResolveChatAccess: vi.fn(),
  mockUpdateMany: vi.fn<
    (args: { where: Record<string, unknown>; data?: Record<string, unknown> }) => Promise<{
      count: number;
    }>
  >(async () => ({ count: 1 })),
  mockTransaction: vi.fn(async (input: unknown) => {
    if (typeof input === "function") {
      return (input as (tx: unknown) => Promise<unknown>)({
        chatSession: { updateMany: mockUpdateMany },
      });
    }
    return input;
  }),
  mockReleaseCheckout: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findFirst: mockFindFirst, updateMany: mockUpdateMany },
    $transaction: mockTransaction,
  },
}));

vi.mock("@/lib/cowork/access", () => ({
  resolveChatAccess: (...args: unknown[]) => mockResolveChatAccess(...args),
}));

vi.mock("@/lib/coder/worktree-removal", async () => {
  const actual = await vi.importActual<typeof import("@/lib/coder/worktree-removal")>(
    "@/lib/coder/worktree-removal",
  );
  return { ...actual, releaseChatCheckout: mockReleaseCheckout };
});

import {
  archiveChat,
  canUnarchive,
  refuseArchivedRun,
  unarchiveChat,
  unarchiveChats,
} from "@/lib/chat/archive";
import { CoderCleanupError } from "@/lib/coder/worktree-removal";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";
import { ARCHIVE_TIMEOUT_MS, CleanupTimeoutError } from "@/lib/coder/cleanup-budget";

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockReleaseCheckout.mockResolvedValue(undefined);
  mockResolveChatAccess.mockImplementation(async (viewerId: string, sessionId: string) => ({
    session: { id: sessionId, userId: viewerId, createdById: null },
    ownerId: viewerId,
    viewerId,
    projectId: null,
    isOwner: true,
    canManage: true,
  }));
});

describe("canUnarchive", () => {
  it("only lets an ordinary chat come back", () => {
    expect(canUnarchive({ projectId: null })).toBe(true);
    // Its checkout went with the archive.
    expect(canUnarchive({ projectId: "project-1" })).toBe(false);
  });
});

describe("refuseArchivedRun", () => {
  it("refuses an archived project chat", async () => {
    mockFindFirst.mockResolvedValue({ projectId: "project-1", archivedAt: new Date() });

    await expect(refuseArchivedRun("user-1", "chat-1")).rejects.toThrow(/archived/);
  });

  it("refuses a project chat whose archive is still queued", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: new Date(),
    });

    await expect(refuseArchivedRun("user-1", "chat-1")).rejects.toThrow(/archived/);
  });

  it("lets an ordinary chat answer", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: new Date(),
      archivingAt: null,
    });

    await expect(refuseArchivedRun("user-1", "chat-1")).resolves.toBeUndefined();
  });
});

describe("archiveChat", () => {
  it("archives an ordinary chat and the chats it started", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: null,
    });

    await archiveChat("user-1", "chat-1");

    expect(mockReleaseCheckout).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
    expect(mockUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "chat-1", userId: "user-1" },
      data: {
        archivingAt: null,
        archivingForce: false,
        archiveError: null,
        archiveErrorCode: null,
      },
    });
    expect(mockUpdateMany.mock.calls[1]![0]).toMatchObject({
      where: { parentSessionId: "chat-1", userId: "user-1", archivedAt: null },
    });
  });

  it("removes a project chat's checkout before archiving it", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: new Date(),
    });

    await archiveChat("user-1", "chat-1", true);

    expect(mockReleaseCheckout).toHaveBeenCalledWith("user-1", "chat-1", true, expect.anything());
    expect(mockUpdateMany).toHaveBeenCalled();
  });

  it("marks a queued chat only while its mark is still there", async () => {
    const mark = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: mark,
    });

    await archiveChat("user-1", "chat-1");

    expect(mockUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "chat-1", userId: "user-1", archivingAt: mark },
    });
  });

  it("leaves a queued chat alone when it was unarchived before the pass reached it", async () => {
    const claim = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: null,
    });

    await archiveChat("user-1", "chat-1", false, { claim });

    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("leaves the children alone when an unarchive cancelled the queued archive", async () => {
    const mark = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: mark,
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 0 });

    await archiveChat("user-1", "chat-1");

    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("leaves a chat alone when the user resumed it since the sweep listed it", async () => {
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: null,
      deletingAt: null,
      lastActivityAt: new Date("2026-01-02T00:00:00.000Z"),
    });

    expect(await archiveChat("user-1", "chat-1", false, { idleBefore: cutoff })).toBe(false);
    expect(mockReleaseCheckout).not.toHaveBeenCalled();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("claims an idle chat only while it is still quiet before archiving it", async () => {
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: null,
      deletingAt: null,
      lastActivityAt: new Date("2025-12-01T00:00:00.000Z"),
    });

    expect(await archiveChat("user-1", "chat-1", false, { idleBefore: cutoff })).toBe(true);
    expect(mockUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: {
        id: "chat-1",
        userId: "user-1",
        archivedAt: null,
        archivingAt: null,
        deletingAt: null,
        lastActivityAt: { lt: cutoff },
      },
    });
    expect(mockReleaseCheckout).toHaveBeenCalledWith("user-1", "chat-1", false, expect.anything());
  });

  it("stops before the checkout when another writer claimed the idle row", async () => {
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: null,
      deletingAt: null,
      lastActivityAt: new Date("2025-12-01T00:00:00.000Z"),
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 0 });

    expect(await archiveChat("user-1", "chat-1", false, { idleBefore: cutoff })).toBe(false);
    expect(mockReleaseCheckout).not.toHaveBeenCalled();
  });

  it("reports a chat that is not the user's", async () => {
    mockFindFirst.mockResolvedValue(null);

    await expect(archiveChat("user-1", "chat-9")).rejects.toThrow("Chat not found");
  });

  it("leaves why a queued archive stopped on the row", async () => {
    const mark = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: mark,
    });
    mockReleaseCheckout.mockRejectedValueOnce(
      new CoderCleanupError(
        "The branch has work that has not been pushed yet.",
        409,
        WORKTREE_KEPT_CODE,
      ),
    );

    await expect(archiveChat("user-1", "chat-1", false, { claim: mark })).rejects.toThrow(
      "work that has not been pushed yet",
    );

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "chat-1", userId: "user-1", archivingAt: mark },
        data: {
          archivingAt: null,
          archivingForce: false,
          archiveError: "The branch has work that has not been pushed yet.",
          archiveErrorCode: WORKTREE_KEPT_CODE,
        },
      }),
    );
  });

  it("stops an archive that runs past its deadline and says so on the row", async () => {
    const mark = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: mark,
    });
    mockReleaseCheckout.mockRejectedValueOnce(new CleanupTimeoutError(ARCHIVE_TIMEOUT_MS));

    await expect(archiveChat("user-1", "chat-1", false, { claim: mark })).rejects.toThrow(
      /15 minutes/,
    );

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          archivingAt: null,
          archiveError: expect.stringMatching(/15 minutes/),
          archiveErrorCode: null,
        }),
      }),
    );
  });

  it("keeps an idle sweep failure off the row, since nobody asked for it", async () => {
    const cutoff = new Date("2026-01-01T00:00:00.000Z");
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: null,
      archivingAt: null,
      deletingAt: null,
      lastActivityAt: new Date("2025-12-01T00:00:00.000Z"),
    });
    mockReleaseCheckout.mockRejectedValueOnce(new Error("git is unhappy"));

    await expect(archiveChat("user-1", "chat-1", false, { idleBefore: cutoff })).rejects.toThrow(
      "git is unhappy",
    );

    expect(mockUpdateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { archivingAt: null, archivingForce: false } }),
    );
  });

  it("does nothing to a chat that is already archived", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: new Date(),
      archivingAt: null,
    });

    await archiveChat("user-1", "chat-1");

    expect(mockReleaseCheckout).not.toHaveBeenCalled();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("unarchiveChat", () => {
  it("refuses a project chat", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: "project-1",
      archivedAt: new Date(),
      archivingAt: null,
    });

    await expect(unarchiveChat("user-1", "chat-1")).rejects.toThrow(/cannot be brought back/);
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("refuses when the chat is on its way out", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: new Date(),
      archivingAt: null,
      deletingAt: new Date(),
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(unarchiveChat("user-1", "chat-1")).rejects.toThrow(/being deleted/);
  });

  it("brings an ordinary chat and the chats it started back", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: new Date(),
      archivingAt: null,
    });

    await unarchiveChat("user-1", "chat-1");

    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
    expect(mockUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "chat-1", userId: "user-1" },
      data: { archivedAt: null, archivingAt: null, archivingForce: false },
    });
    expect(mockUpdateMany.mock.calls[1]![0]).toMatchObject({
      where: { parentSessionId: "chat-1", userId: "user-1" },
      data: { archivedAt: null },
    });
  });

  it("takes a queued archive back out of the queue", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: new Date(),
    });

    await unarchiveChat("user-1", "chat-1");

    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
  });

  it("does nothing to a chat that was never archived", async () => {
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: null,
      archivingAt: null,
    });

    await unarchiveChat("user-1", "chat-1");

    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
});

describe("unarchiveChats", () => {
  it("reports each chat that could not come back instead of failing the batch", async () => {
    mockFindFirst
      .mockResolvedValueOnce({ projectId: "project-1", archivedAt: new Date(), archivingAt: null })
      .mockResolvedValueOnce({ projectId: null, archivedAt: new Date(), archivingAt: null });

    const result = await unarchiveChats("user-1", ["chat-1", "chat-2"]);

    expect(result.archived).toEqual(["chat-2"]);
    expect(result.failed).toEqual([
      {
        sessionId: "chat-1",
        error: "Project chats cannot be brought back after archiving.",
      },
    ]);
  });

  it("reports a chat that is not the user's", async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await unarchiveChats("user-1", ["chat-9"]);

    expect(result.archived).toEqual([]);
    expect(result.failed[0]?.error).toBe("Chat not found");
  });

  it("refuses a shared chat the viewer cannot manage", async () => {
    mockResolveChatAccess.mockResolvedValueOnce({
      session: { id: "chat-1", userId: "owner-1", createdById: "someone-else" },
      ownerId: "owner-1",
      viewerId: "user-1",
      projectId: "project-1",
      isOwner: false,
      canManage: false,
    });

    const result = await unarchiveChats("user-1", ["chat-1"]);

    expect(result.archived).toEqual([]);
    expect(result.failed[0]?.error).toBe("Only the chat's owner or creator can manage this chat");
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("unarchives a shared chat under its owner", async () => {
    mockResolveChatAccess.mockResolvedValueOnce({
      session: { id: "chat-1", userId: "owner-1", createdById: "user-1" },
      ownerId: "owner-1",
      viewerId: "user-1",
      projectId: "project-1",
      isOwner: false,
      canManage: true,
    });
    mockFindFirst.mockResolvedValue({
      projectId: null,
      archivedAt: new Date(),
      archivingAt: null,
    });

    const result = await unarchiveChats("user-1", ["chat-1"]);

    expect(result.archived).toEqual(["chat-1"]);
    expect(mockUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "chat-1", userId: "owner-1" },
      data: { archivedAt: null, archivingAt: null, archivingForce: false },
    });
  });
});
