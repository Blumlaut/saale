import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARCHIVE_TIMEOUT_MS,
  CleanupTimeoutError,
  startCleanupBudget,
} from "@/lib/coder/cleanup-budget";

afterEach(() => {
  vi.useRealTimers();
});

describe("startCleanupBudget", () => {
  it("allows an archive fifteen minutes in total", () => {
    expect(ARCHIVE_TIMEOUT_MS).toBe(15 * 60 * 1000);
    expect(startCleanupBudget().secondsLeft()).toBe(15 * 60);
  });

  it("hands each step only what is left of the deadline", () => {
    vi.useFakeTimers();
    const budget = startCleanupBudget();

    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(budget.secondsLeft()).toBe(5 * 60);
  });

  it("throws once the deadline has passed", () => {
    vi.useFakeTimers();
    const budget = startCleanupBudget();

    vi.advanceTimersByTime(ARCHIVE_TIMEOUT_MS);

    expect(() => budget.secondsLeft()).toThrow(CleanupTimeoutError);
    expect(() => budget.secondsLeft()).toThrow(/15 minutes/);
  });
});
