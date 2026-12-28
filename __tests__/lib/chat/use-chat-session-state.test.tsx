// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const mockFetchJson = vi.fn();
const mockPatchJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  patchJson: (...args: unknown[]) => mockPatchJson(...args),
}));

import { useChatSessionState } from "@/components/chat/use-chat-session-state";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useChatSessionState", () => {
  it("applySession applies server metadata (model, thinking)", () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({
        modelProvider: "openai",
        modelName: "gpt-4o",
        thinkingLevel: "high",
      });
    });

    expect(result.current.modelId).toBe("openai/gpt-4o");
    expect(result.current.thinkingLevel).toBe("high");
  });

  it("applySession does NOT echo server data back as a redundant PATCH", async () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({ modelProvider: "openai", modelName: "gpt-4o" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(mockPatchJson).not.toHaveBeenCalled();
  });

  it("debounces a user model change into one PATCH", async () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.setModelId("openai/gpt-4o");
    });
    // Changing again inside the debounce window cancels the first timer.
    act(() => {
      result.current.setModelId("anthropic/claude-sonnet-4");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(mockPatchJson).toHaveBeenCalledTimes(1);
    expect(mockPatchJson).toHaveBeenCalledWith("/api/chat/sessions/sess-1", {
      modelProvider: "anthropic",
      modelName: "claude-sonnet-4",
      thinkingLevel: "off",
    });
  });

  it("clears the chat's own pick when the model goes back to Default", async () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({
        modelProvider: "openai",
        modelName: "gpt-4o",
        thinkingLevel: "high",
      });
    });
    act(() => {
      result.current.setModelId("");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });

    expect(mockPatchJson).toHaveBeenCalledWith("/api/chat/sessions/sess-1", {
      modelProvider: null,
      modelName: null,
      thinkingLevel: "high",
    });
  });

  it("follows a pick the server dropped (Default chosen elsewhere)", () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({ modelProvider: "openai", modelName: "gpt-4o" });
    });
    act(() => {
      result.current.applySession({ modelProvider: null, modelName: null });
    });

    expect(result.current.modelId).toBe("");
  });

  it("keeps an unsaved pick when a reload still reports the old model", async () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({ modelProvider: null, modelName: null });
      result.current.setModelId("openai/gpt-4o");
    });
    // The reload lands before the debounced PATCH has reached the server.
    act(() => {
      result.current.applySession({ modelProvider: null, modelName: null });
    });

    expect(result.current.modelId).toBe("openai/gpt-4o");
  });

  it("keeps the model and default when a title arrives on its own", () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({
        title: "Fix the sidebar refresh",
        modelProvider: "openai",
        modelName: "gpt-4o",
        defaultModel: { provider: "anthropic", name: "claude-sonnet-4" },
      });
    });
    act(() => {
      result.current.applySession({ title: "Fix the sidebar refresh" });
    });

    expect(result.current.modelId).toBe("openai/gpt-4o");
    expect(result.current.defaultModelId).toBe("anthropic/claude-sonnet-4");
  });

  it("applySession announces a title the server assigned to a new chat", () => {
    // A new chat is named by its first message, server-side: no click happens,
    // so the lists outside this component only learn about it from the event.
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({ title: "Fix the sidebar refresh" });
    });

    expect(result.current.sessionTitle).toBe("Fix the sidebar refresh");
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chat-sessions-changed" }),
    );
  });

  it("applySession stays quiet when the title did not change", () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    act(() => {
      result.current.applySession({ title: "Same title" });
    });
    dispatchSpy.mockClear();

    // Every reload after a run carries the title again. an unchanged one must
    // not send the sidebars off to refetch.
    act(() => {
      result.current.applySession({
        title: "Same title",
        modelProvider: "openai",
        modelName: "gpt-4o",
      });
    });

    expect(dispatchSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "chat-sessions-changed" }),
    );
  });

  it("saveTitle sanitizes, patches and notifies other tabs", async () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const { result } = renderHook(() => useChatSessionState("sess-1"));

    await act(async () => {
      await result.current.saveTitle("  My\x00 New Title  ");
    });

    expect(mockPatchJson).toHaveBeenCalledWith("/api/chat/sessions/sess-1", {
      title: "My New Title",
    });
    expect(result.current.sessionTitle).toBe("My New Title");
    expect(result.current.editingTitle).toBe(false);
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chat-sessions-changed" }),
    );
  });

  it("saveTitle ignores empty titles without patching", async () => {
    const { result } = renderHook(() => useChatSessionState("sess-1"));
    await act(async () => {
      await result.current.saveTitle("   ");
    });
    expect(mockPatchJson).not.toHaveBeenCalled();
  });
});
