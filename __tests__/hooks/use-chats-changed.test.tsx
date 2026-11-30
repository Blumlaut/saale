// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { CHATS_POLL_MS, useChatsChanged } from "@/hooks/use-chats-changed";
import { broadcastChatsChanged } from "@/lib/chat/session-events";

/**
 * Every list of chats reads itself through this one subscription, so what it
 * covers is the whole answer to "when does a row I am looking at get stale".
 */

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

describe("useChatsChanged", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility("visible");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-reads when a change is broadcast", () => {
    const refresh = vi.fn();
    renderHook(() => useChatsChanged(refresh));

    act(() => broadcastChatsChanged());

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("re-reads on the poll while the tab is visible, and not while it is hidden", () => {
    const refresh = vi.fn();
    renderHook(() => useChatsChanged(refresh));

    act(() => void vi.advanceTimersByTime(CHATS_POLL_MS));
    expect(refresh).toHaveBeenCalledTimes(1);

    setVisibility("hidden");
    act(() => void vi.advanceTimersByTime(CHATS_POLL_MS));
    expect(refresh).toHaveBeenCalledTimes(1);

    // Coming back to the tab is what the hidden poll was waiting for.
    act(() => window.dispatchEvent(new Event("focus")));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("stops listening when the list goes away", () => {
    const refresh = vi.fn();
    const { unmount } = renderHook(() => useChatsChanged(refresh));

    unmount();
    act(() => broadcastChatsChanged());
    act(() => void vi.advanceTimersByTime(CHATS_POLL_MS));

    expect(refresh).not.toHaveBeenCalled();
  });
});
