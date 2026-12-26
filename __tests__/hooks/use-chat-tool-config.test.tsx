// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const fetchJson = vi.fn();
const patchJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => fetchJson(...args),
  patchJson: (...args: unknown[]) => patchJson(...args),
}));
vi.mock("@/hooks/use-chats-changed", () => ({ useChatsChanged: () => {} }));

import { useChatToolConfig } from "@/hooks/use-chat-tool-config";

beforeEach(() => {
  vi.clearAllMocks();
  fetchJson.mockResolvedValue({ session: { toolConfig: { infra: false, web: true } } });
  patchJson.mockResolvedValue({});
});

describe("useChatToolConfig", () => {
  it("loads the chat's effective tool switches", async () => {
    const { result } = renderHook(() => useChatToolConfig("chat-1"));

    await waitFor(() => expect(result.current.toolConfig).toEqual({ infra: false, web: true }));
    expect(fetchJson).toHaveBeenCalledWith("/api/chat/sessions/chat-1");
  });

  it("persists only the flipped category", async () => {
    const { result } = renderHook(() => useChatToolConfig("chat-1"));
    await waitFor(() => expect(result.current.toolConfig).not.toBeNull());

    act(() => {
      result.current.toggleTool("infra");
    });

    expect(result.current.toolConfig?.infra).toBe(true);
    expect(patchJson).toHaveBeenCalledWith("/api/chat/sessions/chat-1", {
      toolConfig: { infra: true },
    });
  });

  it("reverts the switch when the save fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    patchJson.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useChatToolConfig("chat-1"));
    await waitFor(() => expect(result.current.toolConfig).not.toBeNull());

    await act(async () => {
      result.current.toggleTool("infra");
    });

    expect(result.current.toolConfig?.infra).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
