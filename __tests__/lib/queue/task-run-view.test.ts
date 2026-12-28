import { describe, it, expect } from "vitest";
import { taskRunView } from "@/lib/queue/task-run-view";

describe("taskRunView", () => {
  it("parses the stored payloads and reports the run's length", () => {
    const view = taskRunView({
      id: "run-1",
      status: "completed",
      input: '{"a":1}',
      output: '["done"]',
      error: null,
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      completedAt: new Date("2026-01-01T00:00:02.500Z"),
    });

    expect(view).toEqual({
      id: "run-1",
      status: "completed",
      input: { a: 1 },
      output: ["done"],
      error: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:02.500Z",
      duration: 2500,
    });
  });

  it("leaves out the times of a run that never started", () => {
    const view = taskRunView({
      id: "run-2",
      status: "pending",
      input: null,
      output: null,
      error: "boom",
      startedAt: null,
      completedAt: null,
    });

    expect(view).toEqual({
      id: "run-2",
      status: "pending",
      input: null,
      output: null,
      error: "boom",
      duration: null,
    });
    expect("startedAt" in view).toBe(false);
    expect("completedAt" in view).toBe(false);
  });
});
