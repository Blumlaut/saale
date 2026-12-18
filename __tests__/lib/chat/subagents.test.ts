import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The subagent list is what the sidebar, the panel and the API read, so its
 * status has to come from the same two places the rest of the app uses: Redis
 * for a live generation, and the approval gate's own store for a card nobody
 * answered.
 */

const mockFindFirst = vi.fn();
const mockFindMany = vi.fn();
const mockFindMessage = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      findMany: (...args: unknown[]) => mockFindMany(...args),
    },
    chatMessage: {
      findFirst: (...args: unknown[]) => mockFindMessage(...args),
    },
  },
}));

const mockGetActiveSessions = vi.fn();
vi.mock("@/lib/redis", () => ({
  getActiveSessions: (...args: unknown[]) => mockGetActiveSessions(...args),
}));

const mockGetPendingApprovals = vi.fn();
vi.mock("@/lib/pi/tool-approval-gate", () => ({
  getPendingApprovals: (...args: unknown[]) => mockGetPendingApprovals(...args),
}));

import {
  hasWorkingSubagent,
  listSubagents,
  readSubagents,
  subagentStatus,
} from "@/lib/chat/subagents";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import { MAX_SUBAGENT_REPORT_CHARS } from "@/lib/chat/subagent-report-limit";

const USER_ID = "user-1";
const PARENT_ID = "chat-parent";

function child(overrides: Record<string, unknown> = {}) {
  return {
    id: "child-1",
    title: "Check the lock order",
    agentRole: "scout",
    messageCount: 4,
    lastActivityAt: new Date("2026-11-29T10:00:00.000Z"),
    activeToolName: null,
    ...overrides,
  };
}

describe("subagentStatus", () => {
  it("puts a card in front of a live run", () => {
    expect(subagentStatus({ running: true, waiting: false })).toBe("running");
    expect(subagentStatus({ running: true, waiting: true })).toBe("waiting");
    expect(subagentStatus({ running: false, waiting: false })).toBe("idle");
  });
});

describe("listSubagents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindFirst.mockResolvedValue({ projectId: "project-1" });
    mockFindMany.mockResolvedValue([]);
    mockGetActiveSessions.mockResolvedValue(new Set<string>());
    mockGetPendingApprovals.mockResolvedValue([]);
  });

  it("reports what each child is doing, and where its chat is", async () => {
    mockFindMany.mockResolvedValue([
      child({ id: "child-a", activeToolName: "bash" }),
      child({ id: "child-b", title: "Run the tests", agentRole: "worker" }),
    ]);
    mockGetActiveSessions.mockResolvedValue(new Set(["child-a"]));
    mockGetPendingApprovals.mockResolvedValue([{ toolCallId: "call-1" }]);

    const subagents = await listSubagents(USER_ID, PARENT_ID);

    expect(subagents).toEqual([
      {
        id: "child-a",
        name: subagentNameFor("child-a"),
        title: "Check the lock order",
        role: "scout",
        roleLabel: "Scout",
        status: "waiting",
        activeToolName: "bash",
        messageCount: 4,
        lastActivityAt: "2026-11-29T10:00:00.000Z",
        href: "/dashboard/coder/project-1/child-a",
      },
      {
        id: "child-b",
        name: subagentNameFor("child-b"),
        title: "Run the tests",
        role: "worker",
        roleLabel: "Worker",
        status: "idle",
        // An idle child is not running anything, whatever the row last recorded.
        activeToolName: null,
        messageCount: 4,
        lastActivityAt: "2026-11-29T10:00:00.000Z",
        href: "/dashboard/coder/project-1/child-b",
      },
    ]);
    // A child on its way out is gone from the fold at once.
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ parentSessionId: PARENT_ID, deletingAt: null }),
      }),
    );
    // Only the live child can be holding a card open.
    expect(mockGetPendingApprovals).toHaveBeenCalledTimes(1);
    expect(mockGetPendingApprovals).toHaveBeenCalledWith("child-a");
  });

  it("lists a normal chat's children under the chat page", async () => {
    mockFindFirst.mockResolvedValue({ projectId: null });
    mockFindMany.mockResolvedValue([child({ id: "child-c" })]);

    const [subagent] = await listSubagents(USER_ID, PARENT_ID);

    expect(subagent?.href).toBe("/dashboard/chat/child-c");
  });

  it("asks nothing more when the chat has no children", async () => {
    const subagents = await listSubagents(USER_ID, PARENT_ID);

    expect(subagents).toEqual([]);
    expect(mockGetActiveSessions).not.toHaveBeenCalled();
    expect(mockGetPendingApprovals).not.toHaveBeenCalled();
  });

  it("never lists another user's children", async () => {
    mockFindFirst.mockResolvedValue(null);

    expect(await listSubagents(USER_ID, PARENT_ID)).toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("readSubagents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindFirst.mockResolvedValue({ projectId: "project-1" });
    mockFindMany.mockResolvedValue([child({ id: "child-a" }), child({ id: "child-b" })]);
    mockGetActiveSessions.mockResolvedValue(new Set<string>());
    mockGetPendingApprovals.mockResolvedValue([]);
    mockFindMessage.mockResolvedValue({ content: " The lock is taken twice. " });
  });

  it("carries the answer each child last gave", async () => {
    const readings = await readSubagents(USER_ID, PARENT_ID);

    expect(readings.map((reading) => reading.reply)).toEqual([
      "The lock is taken twice.",
      "The lock is taken twice.",
    ]);
    expect(mockFindMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sessionId: "child-a", role: "assistant" }),
      }),
    );
  });

  it("reads one child, and nothing else", async () => {
    const readings = await readSubagents(USER_ID, PARENT_ID, { sessionId: "child-b" });

    expect(readings.map((reading) => reading.id)).toEqual(["child-b"]);
    expect(mockFindMessage).toHaveBeenCalledTimes(1);
    expect(mockFindMessage).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ sessionId: "child-b" }) }),
    );
  });

  it("reports no answer for a child that has not written one", async () => {
    mockFindMessage.mockResolvedValue(null);

    const [reading] = await readSubagents(USER_ID, PARENT_ID, { sessionId: "child-a" });

    expect(reading?.reply).toBe("");
  });

  it("carries a long answer whole, up to the carrier's bound", async () => {
    const long = "y".repeat(5_000);
    mockFindMessage.mockResolvedValue({ content: ` ${long} ` });

    const [reading] = await readSubagents(USER_ID, PARENT_ID, { sessionId: "child-a" });

    expect(reading?.reply).toBe(long);
  });

  it("caps an answer past the carrier's bound", async () => {
    mockFindMessage.mockResolvedValue({
      content: "z".repeat(MAX_SUBAGENT_REPORT_CHARS + 100),
    });

    const [reading] = await readSubagents(USER_ID, PARENT_ID, { sessionId: "child-a" });

    expect(reading?.reply).toHaveLength(MAX_SUBAGENT_REPORT_CHARS);
    expect(reading?.reply.endsWith("…")).toBe(true);
  });
});

describe("hasWorkingSubagent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveSessions.mockResolvedValue(new Set<string>());
  });

  it("says yes while a child is running, so silence is no stall", async () => {
    mockFindMany.mockResolvedValue([{ id: "child-a" }, { id: "child-b" }]);
    mockGetActiveSessions.mockResolvedValue(new Set(["child-b"]));

    expect(await hasWorkingSubagent(USER_ID, PARENT_ID)).toBe(true);
  });

  it("says no when every child has stopped, or there is none", async () => {
    mockFindMany.mockResolvedValue([{ id: "child-a" }]);
    expect(await hasWorkingSubagent(USER_ID, PARENT_ID)).toBe(false);

    mockFindMany.mockResolvedValue([]);
    expect(await hasWorkingSubagent(USER_ID, PARENT_ID)).toBe(false);
  });
});
