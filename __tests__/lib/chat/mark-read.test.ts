import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The seen report clears the unread dot. The where clause carries the owner, so
 * a guessed session id updates nothing.
 */

const { mockUpdateMany } = vi.hoisted(() => ({ mockUpdateMany: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: { chatSession: { updateMany: mockUpdateMany } } }));

import { markChatRead } from "@/lib/chat/mark-read";

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateMany.mockResolvedValue({ count: 1 });
});

describe("markChatRead", () => {
  it("stamps the chat seen, scoped to its owner", async () => {
    await markChatRead("user-1", "chat-1");

    const args = mockUpdateMany.mock.calls[0]![0] as {
      where: { id: string; userId: string };
      data: { lastSeenAt: Date };
    };
    expect(args.where).toEqual({ id: "chat-1", userId: "user-1" });
    expect(args.data.lastSeenAt).toBeInstanceOf(Date);
  });

  it("updates nothing when the session belongs to someone else", async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 });

    await expect(markChatRead("user-1", "someone-elses-chat")).resolves.toBeUndefined();
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });
});
