import { beforeEach, describe, expect, it, vi } from "vitest";

/** Chat pins belong to one viewer, so a shared project's pins stay private. */

const { mockFindMany, mockFindFirst, mockUpsert, mockDeleteMany } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockFindFirst: vi.fn(),
  mockUpsert: vi.fn(),
  mockDeleteMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    chatSessionPin: {
      findMany: mockFindMany,
      findFirst: mockFindFirst,
      upsert: mockUpsert,
      deleteMany: mockDeleteMany,
    },
  },
}));

import { isSessionPinned, pinnedSessionIds, setSessionPinned } from "@/lib/chat/pins";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindMany.mockResolvedValue([]);
  mockFindFirst.mockResolvedValue(null);
  mockUpsert.mockResolvedValue({});
  mockDeleteMany.mockResolvedValue({ count: 1 });
});

describe("pinnedSessionIds", () => {
  it("reads only the viewer's rows for the given chats", async () => {
    mockFindMany.mockResolvedValue([{ sessionId: "s1" }]);

    expect([...(await pinnedSessionIds("viewer-1", ["s1", "s2"]))]).toEqual(["s1"]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { userId: "viewer-1", sessionId: { in: ["s1", "s2"] } },
      select: { sessionId: true },
    });
  });

  it("skips the query when there are no chats", async () => {
    expect((await pinnedSessionIds("viewer-1", [])).size).toBe(0);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("setSessionPinned", () => {
  it("creates one viewer's pin without touching anyone else's", async () => {
    await setSessionPinned("viewer-1", "s1", true);

    expect(mockUpsert).toHaveBeenCalledWith({
      where: { sessionId_userId: { sessionId: "s1", userId: "viewer-1" } },
      create: expect.objectContaining({ sessionId: "s1", userId: "viewer-1" }),
      update: {},
    });
  });

  it("removes only this viewer's pin", async () => {
    await setSessionPinned("viewer-1", "s1", false);

    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { sessionId: "s1", userId: "viewer-1" },
    });
  });
});

describe("isSessionPinned", () => {
  it("checks this viewer's row", async () => {
    expect(await isSessionPinned("viewer-1", "s1")).toBe(false);
    mockFindFirst.mockResolvedValue({ id: "pin-1" });
    expect(await isSessionPinned("viewer-1", "s1")).toBe(true);
    expect(mockFindFirst).toHaveBeenLastCalledWith({
      where: { userId: "viewer-1", sessionId: "s1" },
      select: { id: true },
    });
  });
});
