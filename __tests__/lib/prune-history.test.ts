import { describe, it, expect, vi } from "vitest";
import { pruneHistory } from "@/lib/prune-history";

/** A history table over the rows the read would return, newest first. */
function tableWith(rows: Array<{ id: string; createdAt: Date }>) {
  return {
    findMany: vi.fn().mockResolvedValue(rows),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
}

describe("pruneHistory", () => {
  it("deletes every row of the owner older than the oldest kept one", async () => {
    const table = tableWith([
      { id: "run-2", createdAt: new Date("2026-01-03T00:00:00Z") },
      { id: "run-1", createdAt: new Date("2026-01-01T00:00:00Z") },
    ]);

    await pruneHistory({ table, where: { taskId: "task-1" }, limit: 2 });

    expect(table.deleteMany).toHaveBeenCalledWith({
      where: { taskId: "task-1", createdAt: { lt: new Date("2026-01-01T00:00:00Z") } },
    });
  });

  it("leaves the table alone while it holds fewer rows than the limit", async () => {
    const table = tableWith([{ id: "run-1", createdAt: new Date("2026-01-01T00:00:00Z") }]);

    await pruneHistory({ table, where: { taskId: "task-1" }, limit: 2 });

    expect(table.deleteMany).not.toHaveBeenCalled();
  });
});
