import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The two passes that move chats on their own: archiving the idle ones, and
 * deleting the archived ones past their window.
 *
 * Which chats are due is this module's job. Whether a chat may leave (a
 * checkout holding work, a run in flight) belongs to `archiveChat` and
 * `deleteChatSession`, and their refusal is a chat that stays.
 */

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: { findUnique: vi.fn() },
    adminSettings: { findUnique: vi.fn() },
    user: { findMany: vi.fn() },
    chatSession: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/chat/archive", async () => {
  const actual = await vi.importActual<typeof import("@/lib/chat/archive")>("@/lib/chat/archive");
  return { ...actual, archiveChat: vi.fn() };
});

vi.mock("@/lib/chat/delete-session", () => ({ deleteChatSession: vi.fn() }));
vi.mock("@/lib/redis", () => ({ getActiveSessions: vi.fn() }));

import { prisma } from "@/lib/db";
import { archiveChat } from "@/lib/chat/archive";
import { deleteChatSession } from "@/lib/chat/delete-session";
import { getActiveSessions } from "@/lib/redis";
import { CoderCleanupError } from "@/lib/coder/worktree-removal";
import { sweepChatArchive } from "@/lib/chat/archive-sweep";

/* eslint-disable @typescript-eslint/no-explicit-any */
const findUsers = vi.mocked(prisma.user.findMany as any);
const findChats = vi.mocked(prisma.chatSession.findMany as any);
const updateChats = vi.mocked(prisma.chatSession.updateMany as any);
const archive = vi.mocked(archiveChat as any);
const remove = vi.mocked(deleteChatSession as any);
const active = vi.mocked(getActiveSessions as any);
/* eslint-enable @typescript-eslint/no-explicit-any */

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.clearAllMocks();
  findUsers.mockResolvedValue([{ id: "u-1", settings: { autoArchiveDays: 30 } }]);
  findChats.mockResolvedValue([]);
  updateChats.mockResolvedValue({ count: 1 });
  archive.mockResolvedValue(true);
  remove.mockResolvedValue({ title: "Old chat" });
  active.mockResolvedValue(new Set<string>());
});

describe("archiveIdleChats", () => {
  it("archives what went quiet inside the account's own window", async () => {
    findChats.mockResolvedValue([{ id: "chat-1" }]);

    const result = await sweepChatArchive();

    expect(archive).toHaveBeenCalledWith("u-1", "chat-1", false, {
      idleBefore: expect.any(Date),
    });
    expect(result.archived).toBe(1);

    const where = findChats.mock.calls[0]?.[0]?.where as Record<string, unknown>;
    const cutoff = (where.lastActivityAt as { lt: Date }).lt;
    const age = Date.now() - cutoff.getTime();
    expect(age).toBeGreaterThanOrEqual(29 * DAY);
    expect(age).toBeLessThanOrEqual(31 * DAY);
    // A pinned chat is the user saying "keep this where I can see it".
    expect(where).toMatchObject({ pins: { none: {} }, archivedAt: null, parentSessionId: null });
  });

  it("gives an account that never opened the settings page the default window", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: null }]);
    findChats.mockResolvedValue([{ id: "chat-1" }]);

    await sweepChatArchive();

    const where = findChats.mock.calls[0]?.[0]?.where as { lastActivityAt: { lt: Date } };
    const age = Date.now() - where.lastActivityAt.lt.getTime();
    expect(age).toBeGreaterThanOrEqual(29 * DAY);
    expect(age).toBeLessThanOrEqual(31 * DAY);
    expect(archive).toHaveBeenCalledWith("u-1", "chat-1", false, {
      idleBefore: expect.any(Date),
    });
  });

  it("skips an account that turned archiving off", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: { autoArchiveDays: 0 } }]);

    await sweepChatArchive();

    expect(findChats).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it("leaves a chat with a run in flight alone", async () => {
    findChats.mockResolvedValue([{ id: "chat-1" }]);
    active.mockResolvedValue(new Set(["chat-1"]));

    const result = await sweepChatArchive();

    expect(archive).not.toHaveBeenCalled();
    expect(result.kept).toBe(1);
  });

  it("counts a chat the sweep could not claim as kept", async () => {
    findChats.mockResolvedValue([{ id: "chat-1" }]);
    archive.mockResolvedValue(false);

    const result = await sweepChatArchive();

    expect(result).toMatchObject({ archived: 0, kept: 1 });
  });

  it("keeps a chat whose checkout git will not let go", async () => {
    findChats.mockResolvedValue([{ id: "chat-1" }]);
    archive.mockRejectedValue(new CoderCleanupError("The branch exists nowhere else", 409));

    const result = await sweepChatArchive();

    expect(result).toMatchObject({ archived: 0, kept: 1 });
  });
});

describe("purgeArchivedChats", () => {
  it("deletes the archived chats past the account's window", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: { archivedRetentionDays: 7 } }]);
    findChats.mockResolvedValue([{ id: "chat-1" }]);

    const result = await sweepChatArchive();

    expect(remove).toHaveBeenCalledWith("u-1", "chat-1");
    expect(result.purged).toBe(1);

    // The second read is the archive's; the first is the idle pass.
    const where = findChats.mock.calls[1]?.[0]?.where as { archivedAt: { lt: Date } };
    const age = Date.now() - where.archivedAt.lt.getTime();
    expect(age).toBeGreaterThanOrEqual(6 * DAY);
    expect(age).toBeLessThanOrEqual(8 * DAY);
  });

  it("keeps a chat the user unarchived before the purge claimed it", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: { archivedRetentionDays: 7 } }]);
    findChats.mockResolvedValue([{ id: "chat-1" }]);
    updateChats.mockResolvedValue({ count: 0 });

    const result = await sweepChatArchive();

    expect(remove).not.toHaveBeenCalled();
    expect(result.purged).toBe(0);
  });

  it("keeps every archived chat when the account has no window", async () => {
    const result = await sweepChatArchive();

    expect(remove).not.toHaveBeenCalled();
    expect(result.purged).toBe(0);
  });

  it("never deletes a chat that is answering", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: { archivedRetentionDays: 7 } }]);
    findChats.mockResolvedValue([{ id: "chat-1" }]);
    active.mockResolvedValue(new Set(["chat-1"]));

    const result = await sweepChatArchive();

    expect(remove).not.toHaveBeenCalled();
    expect(result.purged).toBe(0);
  });

  it("keeps going when one chat cannot be deleted", async () => {
    findUsers.mockResolvedValue([{ id: "u-1", settings: { archivedRetentionDays: 7 } }]);
    findChats.mockResolvedValue([{ id: "chat-1" }, { id: "chat-2" }]);
    remove.mockRejectedValueOnce(new Error("db blip")).mockResolvedValueOnce({ title: "Second" });

    const result = await sweepChatArchive();

    expect(result.purged).toBe(1);
  });
});
