import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who the chat list draws under a chat, once a chat has someone else in it. */

const { mockGroupBy, mockUserFindMany } = vi.hoisted(() => ({
  mockGroupBy: vi.fn(),
  mockUserFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatMessage: { groupBy: mockGroupBy },
    user: { findMany: mockUserFindMany },
  },
}));

import { participantsBySession } from "@/lib/cowork/participants";

const OWNER = { id: "owner", name: "Ada Lovelace", username: "ada", image: null };
const MEMBER = { id: "member", name: "Grace Hopper", username: "grace", image: "/grace.png" };

function at(minute: number): Date {
  return new Date(`2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUserFindMany.mockResolvedValue([OWNER, MEMBER]);
});

describe("participantsBySession", () => {
  it("includes the viewer and orders each chat by everyone's latest message", async () => {
    mockGroupBy.mockResolvedValue([
      { sessionId: "s1", senderId: "owner", _max: { createdAt: at(10) } },
      { sessionId: "s1", senderId: "member", _max: { createdAt: at(20) } },
    ]);

    const result = await participantsBySession([{ id: "s1", userId: "owner" }], "owner");

    expect(result.get("s1")).toEqual([
      { id: "member", name: "Grace Hopper", image: "/grace.png" },
      { id: "owner", name: "Ada Lovelace", image: null },
    ]);
  });

  it("maps a legacy sender-less message to the owner without duplicating them", async () => {
    mockGroupBy.mockResolvedValue([
      { sessionId: "s1", senderId: null, _max: { createdAt: at(5) } },
      { sessionId: "s1", senderId: "owner", _max: { createdAt: at(15) } },
    ]);

    const result = await participantsBySession([{ id: "s1", userId: "owner" }], "member");

    expect(result.get("s1")).toEqual([{ id: "owner", name: "Ada Lovelace", image: null }]);
    expect(mockUserFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["owner"] } } }),
    );
  });

  it("leaves a private chat where only the viewer posted empty", async () => {
    mockGroupBy.mockResolvedValue([
      { sessionId: "s1", senderId: "owner", _max: { createdAt: at(10) } },
    ]);

    const result = await participantsBySession([{ id: "s1", userId: "owner" }], "owner");

    expect(result.size).toBe(0);
  });

  it("leaves a chat with no user messages out of the map", async () => {
    mockGroupBy.mockResolvedValue([]);

    const result = await participantsBySession([{ id: "s1", userId: "owner" }], "owner");

    expect(result.size).toBe(0);
    expect(mockUserFindMany).not.toHaveBeenCalled();
  });
});
