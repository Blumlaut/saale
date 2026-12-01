// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import { FILES_POLL_MS, useFilesChanged } from "@/hooks/use-files-changed";
import { broadcastFilesChanged } from "@/lib/files/events";

/**
 * An open view reads again on the three things that can have written a file
 * under it: a broadcast, the window coming back, and the poll.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useFilesChanged", () => {
  it("reads again on a broadcast, without waiting for the poll", () => {
    const refresh = vi.fn();
    renderHook(() => useFilesChanged(refresh));

    broadcastFilesChanged();

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("re-reads on the poll while the tab is visible", () => {
    const refresh = vi.fn();
    renderHook(() => useFilesChanged(refresh));

    vi.advanceTimersByTime(FILES_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    // A hidden tab does not spend requests on a file nobody is looking at.
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.advanceTimersByTime(FILES_POLL_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops listening once the view is gone", () => {
    const refresh = vi.fn();
    const { unmount } = renderHook(() => useFilesChanged(refresh));
    unmount();

    broadcastFilesChanged();
    vi.advanceTimersByTime(FILES_POLL_MS);

    expect(refresh).not.toHaveBeenCalled();
  });
});
