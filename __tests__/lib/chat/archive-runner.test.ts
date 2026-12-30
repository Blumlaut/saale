import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The archives a user does not wait for.
 *
 * A request marks the chats and answers; this module puts them away. What has
 * to hold: the mark is what the lists read, a checkout holding work refuses
 * before anything is marked, and an archive that fails puts the row back
 * instead of leaving a chat greyed forever.
 */

const chats = new Map<
  string,
  {
    userId: string;
    projectId: string | null;
    archivedAt: Date | null;
    archiveError: string | null;
    archiveErrorCode: string | null;
  }
>();
const marked = new Map<string, { userId: string; archivingForce: boolean; archivingAt: Date }>();

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: {
      findFirst: async ({ where }: { where: { id?: string; userId?: string } }) => {
        if (where.id === undefined) {
          const first = marked.entries().next();
          if (first.done) return null;
          const [id, row] = first.value;
          return {
            id,
            userId: row.userId,
            archivingForce: row.archivingForce,
            archivingAt: row.archivingAt,
          };
        }
        const chat = chats.get(where.id);
        if (!chat || chat.userId !== where.userId) return null;
        return {
          projectId: chat.projectId,
          archivedAt: chat.archivedAt,
          archivingAt: marked.get(where.id)?.archivingAt ?? null,
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          userId?: string;
          archivingAt?: Date | null;
          archivedAt?: Date | null;
        };
        data: {
          archivingAt?: Date | null;
          archivingForce?: boolean;
          archiveError?: string | null;
          archiveErrorCode?: string | null;
        };
      }) => {
        const chat = chats.get(where.id);
        if (!chat) return { count: 0 };
        if (where.userId !== undefined && where.userId !== chat.userId) return { count: 0 };
        if (where.archivedAt === null && chat.archivedAt !== null) return { count: 0 };
        const mark = marked.get(where.id);
        if (where.archivingAt !== undefined) {
          const stamped = where.archivingAt?.getTime() ?? null;
          if ((mark?.archivingAt.getTime() ?? null) !== stamped) return { count: 0 };
        }
        if (data.archivingAt === null) {
          marked.delete(where.id);
        } else if (data.archivingAt !== undefined) {
          marked.set(where.id, {
            userId: chat.userId,
            archivingForce: data.archivingForce ?? false,
            archivingAt: data.archivingAt,
          });
        }
        if (data.archiveError !== undefined) chat.archiveError = data.archiveError;
        if (data.archiveErrorCode !== undefined) chat.archiveErrorCode = data.archiveErrorCode;
        return { count: 1 };
      },
    },
  },
}));

/** Whether the chat was still marked when its archive ran. */
const markedAtArchive: boolean[] = [];

const mockArchiveChat = vi.fn(
  async (userId: string, sessionId: string, _force?: boolean, _options?: { claim?: Date }) => {
    markedAtArchive.push(marked.has(sessionId));
    const chat = chats.get(sessionId);
    if (chat) chat.archivedAt = new Date();
    marked.delete(sessionId);
    return true;
  },
);

vi.mock("@/lib/chat/archive", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat/archive")>();
  return {
    ...actual,
    archiveChat: (userId: string, sessionId: string, force = false, options?: { claim?: Date }) =>
      mockArchiveChat(userId, sessionId, force, options),
  };
});

const mockResolveChatAccess = vi.fn();
vi.mock("@/lib/cowork/access", () => ({
  resolveChatAccess: (...args: unknown[]) => mockResolveChatAccess(...args),
}));

const mockRefuse = vi.fn();
vi.mock("@/lib/coder/worktree-removal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/coder/worktree-removal")>();
  return { ...actual, refuseChatWorktreeDelete: (...args: unknown[]) => mockRefuse(...args) };
});

import { queueChatArchives, runArchives } from "@/lib/chat/archive-runner";
import { CoderCleanupError } from "@/lib/coder/worktree-removal";
import { WORKTREE_KEPT_CODE } from "@/lib/coder/force-delete";

const USER_ID = "user-1";
const OTHER_USER = "user-2";

beforeEach(() => {
  vi.clearAllMocks();
  chats.clear();
  marked.clear();
  markedAtArchive.length = 0;
  mockRefuse.mockResolvedValue(undefined);
  chats.set("chat-1", {
    userId: USER_ID,
    projectId: null,
    archivedAt: null,
    archiveError: null,
    archiveErrorCode: null,
  });
  chats.set("chat-2", {
    userId: USER_ID,
    projectId: null,
    archivedAt: null,
    archiveError: null,
    archiveErrorCode: null,
  });
  mockResolveChatAccess.mockImplementation(async (viewerId: string, sessionId: string) => {
    const chat = chats.get(sessionId);
    if (!chat || chat.userId !== viewerId) return null;
    return {
      session: {
        id: sessionId,
        userId: chat.userId,
        projectId: chat.projectId,
        archivedAt: chat.archivedAt,
        archivingAt: marked.get(sessionId)?.archivingAt ?? null,
      },
      ownerId: chat.userId,
      viewerId,
      projectId: chat.projectId,
      isOwner: true,
      canManage: true,
    };
  });
});

describe("queueChatArchives", () => {
  it("marks the chats and archives them in the background", async () => {
    const result = await queueChatArchives(USER_ID, ["chat-1"]);

    expect(result).toEqual({ queued: ["chat-1"], failed: [] });

    await runArchives();
    expect(mockArchiveChat).toHaveBeenCalledWith(USER_ID, "chat-1", false, {
      claim: expect.any(Date),
    });
    // The mark is what the lists read, so it was there while the archive ran.
    expect(markedAtArchive).toEqual([true]);
    expect(marked.has("chat-1")).toBe(false);
  });

  it("archives one chat at a time", async () => {
    await queueChatArchives(USER_ID, ["chat-1", "chat-2"]);
    await runArchives();

    expect(mockArchiveChat.mock.calls).toEqual([
      [USER_ID, "chat-1", false, { claim: expect.any(Date) }],
      [USER_ID, "chat-2", false, { claim: expect.any(Date) }],
    ]);
  });

  it("refuses a checkout holding work, before marking anything", async () => {
    chats.set("chat-1", {
      userId: USER_ID,
      projectId: "project-1",
      archivedAt: null,
      archiveError: null,
      archiveErrorCode: null,
    });
    mockRefuse.mockRejectedValue(
      new CoderCleanupError(
        "The branch wt/chat-1 has work that has not been pushed yet. Push it first, or delete the chat anyway.",
        409,
        WORKTREE_KEPT_CODE,
      ),
    );

    const result = await queueChatArchives(USER_ID, ["chat-1"]);

    expect(result.queued).toEqual([]);
    expect(result.failed).toEqual([
      {
        sessionId: "chat-1",
        error:
          "The branch wt/chat-1 has work that has not been pushed yet. Push it first, or delete the chat anyway.",
        code: WORKTREE_KEPT_CODE,
      },
    ]);
    // The chat and its checkout survive, ready for the confirmed retry.
    expect(marked.has("chat-1")).toBe(false);
    await runArchives();
    expect(mockArchiveChat).not.toHaveBeenCalled();
    // The refusal stays on the row, so a refused archive is never silent.
    expect(chats.get("chat-1")?.archiveError).toBe(
      "The branch wt/chat-1 has work that has not been pushed yet. Push it first, or delete the chat anyway.",
    );
    expect(chats.get("chat-1")?.archiveErrorCode).toBe(WORKTREE_KEPT_CODE);
  });

  it("takes the user's word for it when they confirmed the discard", async () => {
    chats.set("chat-1", {
      userId: USER_ID,
      projectId: "project-1",
      archivedAt: null,
      archiveError: "kept work",
      archiveErrorCode: WORKTREE_KEPT_CODE,
    });

    const result = await queueChatArchives(USER_ID, ["chat-1"], true);

    expect(result).toEqual({ queued: ["chat-1"], failed: [] });
    expect(mockRefuse).not.toHaveBeenCalled();

    // The answer the user gave is what the archive runs with.
    await runArchives();
    expect(mockArchiveChat).toHaveBeenCalledWith(USER_ID, "chat-1", true, {
      claim: expect.any(Date),
    });
    // The new attempt answers the refusal the last one left behind.
    expect(chats.get("chat-1")?.archiveError).toBeNull();
    expect(chats.get("chat-1")?.archiveErrorCode).toBeNull();
  });

  it("never asks about a checkout a normal chat does not have", async () => {
    await queueChatArchives(USER_ID, ["chat-1"]);
    await runArchives();

    expect(mockRefuse).not.toHaveBeenCalled();
  });

  it("reports a chat that is not the user's instead of failing the batch", async () => {
    chats.set("chat-2", {
      userId: OTHER_USER,
      projectId: null,
      archivedAt: null,
      archiveError: null,
      archiveErrorCode: null,
    });

    const result = await queueChatArchives(USER_ID, ["chat-1", "chat-2"]);

    expect(result.queued).toEqual(["chat-1"]);
    expect(result.failed).toEqual([{ sessionId: "chat-2", error: "Chat not found: chat-2" }]);

    await runArchives();
    expect(mockArchiveChat).toHaveBeenCalledTimes(1);
  });

  it("refuses a shared chat the viewer cannot manage", async () => {
    mockResolveChatAccess.mockResolvedValueOnce({
      session: {
        id: "chat-1",
        userId: OTHER_USER,
        projectId: "project-1",
        archivedAt: null,
        archivingAt: null,
      },
      ownerId: OTHER_USER,
      viewerId: USER_ID,
      projectId: "project-1",
      isOwner: false,
      canManage: false,
    });

    const result = await queueChatArchives(USER_ID, ["chat-1"]);

    expect(result.queued).toEqual([]);
    expect(result.failed).toEqual([
      {
        sessionId: "chat-1",
        error: "Only the chat's owner or creator can manage this chat",
      },
    ]);
    expect(marked.has("chat-1")).toBe(false);
  });

  it("counts a repeated id once", async () => {
    const result = await queueChatArchives(USER_ID, ["chat-1", "chat-1"]);

    expect(result).toEqual({ queued: ["chat-1"], failed: [] });
    await runArchives();
    expect(mockArchiveChat).toHaveBeenCalledTimes(1);
  });

  it("skips a chat that is already archived", async () => {
    chats.set("chat-1", {
      userId: USER_ID,
      projectId: null,
      archivedAt: new Date(),
      archiveError: null,
      archiveErrorCode: null,
    });

    const result = await queueChatArchives(USER_ID, ["chat-1"]);

    expect(result).toEqual({ queued: ["chat-1"], failed: [] });
    expect(marked.has("chat-1")).toBe(false);
    await runArchives();
    expect(mockArchiveChat).not.toHaveBeenCalled();
  });
});

describe("runArchives", () => {
  it("puts the row back wearing why when an archive fails, so the chat can be tried again", async () => {
    mockArchiveChat.mockRejectedValueOnce(new Error("disk on fire"));

    await queueChatArchives(USER_ID, ["chat-1"]);
    await runArchives();

    expect(marked.has("chat-1")).toBe(false);
    // The chat is still live: nothing was half-archived behind the failure.
    expect(chats.get("chat-1")?.archivedAt).toBeNull();
    // The row says why it stayed instead of coming back looking untouched.
    expect(chats.get("chat-1")?.archiveError).toBe("disk on fire");
    expect(chats.get("chat-1")?.archiveErrorCode).toBeNull();
  });

  it("drops a stale claim and carries on instead of asking for the same row forever", async () => {
    mockArchiveChat.mockResolvedValueOnce(false);

    await queueChatArchives(USER_ID, ["chat-1", "chat-2"]);
    await runArchives();

    expect(mockArchiveChat).toHaveBeenCalledTimes(2);
    expect(marked.has("chat-1")).toBe(false);
    expect(chats.get("chat-2")?.archivedAt).not.toBeNull();
  });

  it("carries on with the rest of the queue after a failure", async () => {
    mockArchiveChat.mockRejectedValueOnce(new Error("disk on fire"));

    await queueChatArchives(USER_ID, ["chat-1", "chat-2"]);
    await runArchives();

    expect(mockArchiveChat).toHaveBeenCalledTimes(2);
    expect(chats.get("chat-2")?.archivedAt).not.toBeNull();
  });
});
