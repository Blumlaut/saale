import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A child's approval card is shown in the chat that started it, so that chat's
 * reconnect snapshot has to hold the cards its children are waiting on.
 */

const mockFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: { findMany: (...args: unknown[]) => mockFindMany(...args) },
  },
}));

const mockGetPendingApprovals = vi.fn();
vi.mock("@/lib/pi/tool-approval-gate", () => ({
  getPendingApprovals: (...args: unknown[]) => mockGetPendingApprovals(...args),
}));

import { pendingSubagentApprovals } from "@/lib/chat/subagent-approvals";

const PARENT_ID = "chat-parent";

describe("pendingSubagentApprovals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPendingApprovals.mockResolvedValue([]);
  });

  it("gathers the cards its children are waiting on", async () => {
    mockFindMany.mockResolvedValue([{ id: "child-a" }, { id: "child-b" }]);
    mockGetPendingApprovals.mockImplementation((sessionId: string) =>
      Promise.resolve(sessionId === "child-b" ? [{ toolCallId: "call-1" }] : []),
    );

    expect(await pendingSubagentApprovals("user-1", PARENT_ID)).toEqual([{ toolCallId: "call-1" }]);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { parentSessionId: PARENT_ID, userId: "user-1", deletingAt: null },
      }),
    );
  });

  it("asks nothing of a chat with no children", async () => {
    mockFindMany.mockResolvedValue([]);

    expect(await pendingSubagentApprovals("user-1", PARENT_ID)).toEqual([]);
    expect(mockGetPendingApprovals).not.toHaveBeenCalled();
  });
});
