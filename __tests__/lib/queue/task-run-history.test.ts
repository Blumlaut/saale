import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    taskRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock("bullmq", () => ({ Queue: vi.fn() }));

import { prisma } from "@/lib/db";
import { pruneTaskRuns, TASK_RUN_HISTORY_LIMIT } from "@/lib/queue";

const mockFindMany = vi.mocked(prisma.taskRun.findMany);
const mockDeleteMany = vi.mocked(prisma.taskRun.deleteMany);

/** A full window of kept runs, newest first. */
function keptRunIds(count = TASK_RUN_HISTORY_LIMIT): string[] {
  return Array.from({ length: count }, (_, i) => `run-${i}`);
}

/** The same ids in the shape Prisma returns, newest first. */
function keptRuns(count = TASK_RUN_HISTORY_LIMIT): never[] {
  return keptRunIds(count).map((id, index) => ({
    id,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, count - index)),
  })) as never[];
}

describe("pruneTaskRuns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteMany.mockResolvedValue({ count: 0 });
  });

  it("drops everything older than the newest runs of the task", async () => {
    mockFindMany.mockResolvedValue(keptRuns());

    await pruneTaskRuns("task-1");

    expect(mockFindMany).toHaveBeenCalledWith({
      where: { taskId: "task-1" },
      orderBy: { createdAt: "desc" },
      take: TASK_RUN_HISTORY_LIMIT,
      select: { id: true, createdAt: true },
    });
    // Cuts by age, so a run created after the read survives.
    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { taskId: "task-1", createdAt: { lt: new Date(Date.UTC(2026, 0, 1, 0, 0, 1)) } },
    });
  });

  it("deletes nothing while the task is below the limit", async () => {
    mockFindMany.mockResolvedValue(keptRuns(TASK_RUN_HISTORY_LIMIT - 1));

    await pruneTaskRuns("task-1");

    expect(mockDeleteMany).not.toHaveBeenCalled();
  });
});
