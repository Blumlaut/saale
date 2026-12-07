import { describe, it, expect } from "vitest";
import { splitPinnedSessions, type SessionPin } from "@/lib/chat/session-groups";

const NOW = Date.parse("2025-06-15T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function session(id: string, daysAgo: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    lastActivityAt: new Date(NOW - daysAgo * DAY).toISOString(),
    updatedAt: new Date(NOW - daysAgo * DAY).toISOString(),
    pinned: false,
    ...overrides,
  };
}

describe("splitPinnedSessions", () => {
  it("lifts pinned chats out and leaves the rest in their order", () => {
    const { pinned, unpinned } = splitPinnedSessions([
      session("fresh", 0),
      session("pinned-stale", 40, { pinned: true }),
      session("recent", 2),
      session("pinned-fresh", 1, { pinned: true }),
    ]);

    expect(pinned.map((s) => s.id)).toEqual(["pinned-stale", "pinned-fresh"]);
    expect(unpinned.map((s) => s.id)).toEqual(["fresh", "recent"]);
  });

  it("counts a missing or null pin as unpinned", () => {
    // A list row without the column (older response, nulled value) stays put.
    const oldShape = { id: "legacy", updatedAt: new Date(NOW).toISOString() };
    const nulled = { ...session("nulled", 1), pinned: null };

    const { pinned, unpinned } = splitPinnedSessions<SessionPin & { id: string }>([
      oldShape,
      nulled,
    ]);

    expect(pinned).toEqual([]);
    expect(unpinned.map((s) => s.id)).toEqual(["legacy", "nulled"]);
  });
});
