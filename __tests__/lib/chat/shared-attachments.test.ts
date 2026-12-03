import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Deleting a chat's files.
 *
 * A fork copies an attachment as a row pointing at the same file, so two chats
 * share the bytes. Deleting one of them must not take the other's file with it.
 */

const mockFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatAttachment: { findMany: (...args: unknown[]) => mockFindMany(...args) },
  },
}));

import { attachmentPathsToDelete } from "@/lib/chat/shared-attachments";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
});

describe("attachmentPathsToDelete", () => {
  it("keeps a file another chat still holds", async () => {
    mockFindMany.mockResolvedValue([{ storagePath: "images/shared.webp" }]);

    const paths = await attachmentPathsToDelete({
      userId: "user-1",
      paths: ["images/shared.webp", "images/own.webp"],
      excluded: { sessionId: "session-1" },
    });

    expect(paths).toEqual(["images/own.webp"]);
  });

  it("removes every file when no other chat names one", async () => {
    const paths = await attachmentPathsToDelete({
      userId: "user-1",
      paths: ["images/a.webp", "images/b.webp"],
      excluded: { sessionId: "session-1" },
    });

    expect(paths).toEqual(["images/a.webp", "images/b.webp"]);
  });

  it("asks only about the chat being deleted, for this owner", async () => {
    await attachmentPathsToDelete({
      userId: "user-1",
      paths: ["images/a.webp"],
      excluded: { sessionId: "session-1" },
    });

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          storagePath: { in: ["images/a.webp"] },
          message: { sessionId: { not: "session-1" }, session: { userId: "user-1" } },
        },
      }),
    );
  });

  it("asks the database nothing when the chat has no attachments", async () => {
    await expect(
      attachmentPathsToDelete({
        userId: "user-1",
        paths: [],
        excluded: { sessionId: "session-1" },
      }),
    ).resolves.toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});
