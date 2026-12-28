// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { SAVE_STATE_CLEAR_MS, useSaveState } from "@/app/dashboard/settings/components/save-state";

afterEach(() => vi.useRealTimers());

describe("useSaveState", () => {
  it("clears a saved or failed state once the status line has been read", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSaveState());
    expect(result.current[0]).toBe("idle");

    act(() => result.current[1]("saved"));
    expect(result.current[0]).toBe("saved");
    act(() => vi.advanceTimersByTime(SAVE_STATE_CLEAR_MS));
    expect(result.current[0]).toBe("idle");

    act(() => result.current[1]("error"));
    act(() => vi.advanceTimersByTime(SAVE_STATE_CLEAR_MS - 1));
    expect(result.current[0]).toBe("error");
    act(() => vi.advanceTimersByTime(1));
    expect(result.current[0]).toBe("idle");
  });

  it("holds a state that has no status line to clear", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSaveState());

    for (const state of ["saving", "dirty"] as const) {
      act(() => result.current[1](state));
      act(() => vi.advanceTimersByTime(SAVE_STATE_CLEAR_MS * 2));
      expect(result.current[0]).toBe(state);
    }
  });
});
