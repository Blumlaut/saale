// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  createChatSession: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/chat-session", () => ({ createChatSession: mocks.createChatSession }));

import { useNewChat } from "@/hooks/use-new-chat";

describe("useNewChat", () => {
  beforeEach(() => {
    mocks.push.mockReset();
    mocks.createChatSession.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates a temporary chat and opens it", async () => {
    mocks.createChatSession.mockResolvedValue({ id: "chat-1" });
    const { result } = renderHook(() => useNewChat(true));

    result.current();

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/dashboard/chat/chat-1"));
    expect(mocks.createChatSession).toHaveBeenCalledWith({ temporary: true });
  });

  it("logs the failure and stays where it is", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.createChatSession.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useNewChat(false));

    act(() => result.current());

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Failed to create chat session:", expect.any(Error)),
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
