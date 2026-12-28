// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useHoverPopover } from "@/hooks/use-hover-popover";

describe("useHoverPopover", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes a moment after the pointer leaves", () => {
    const { result } = renderHook(() => useHoverPopover());
    act(() => result.current.setOpen(true));

    act(() => result.current.scheduleClose());
    act(() => void vi.advanceTimersByTime(149));
    expect(result.current.open).toBe(true);

    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.open).toBe(false);
  });

  it("stays open when the pointer reaches the card in time", () => {
    const { result } = renderHook(() => useHoverPopover());
    act(() => result.current.setOpen(true));

    act(() => result.current.scheduleClose());
    act(() => void vi.advanceTimersByTime(100));
    act(() => result.current.cancelClose());
    act(() => void vi.advanceTimersByTime(1000));

    expect(result.current.open).toBe(true);
  });

  it("clears its timer on unmount", () => {
    const { result, unmount } = renderHook(() => useHoverPopover());
    act(() => result.current.scheduleClose());
    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
