// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentsPanel } from "@/components/chat/agents-panel";
import type { SubagentSummary } from "@/lib/chat/subagents";

const mockFetchJson = vi.fn();
const mockPostJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  postJson: (...args: unknown[]) => mockPostJson(...args),
}));

vi.mock("@/components/chat/use-chat-stream", () => ({
  useChatStream: () => ({ connect: vi.fn(), disconnect: vi.fn(), reconnect: vi.fn() }),
}));
vi.mock("@/components/chat/message-list", () => ({
  MessageList: ({ messages }: { messages: Array<{ id: string }> }) => (
    <div data-testid="side-chat-messages">{messages.length} messages</div>
  ),
}));

function summary(overrides: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    id: "child-1",
    name: "Brisk Otter",
    title: "Check the lock order",
    role: "scout",
    roleLabel: "Scout",
    status: "idle",
    activeToolName: null,
    messageCount: 0,
    lastActivityAt: new Date().toISOString(),
    href: "/dashboard/chat/child-1",
    origin: null,
    ...overrides,
  };
}

describe("the Agents panel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchJson.mockResolvedValue({ subagents: [] });
  });

  it("opens a side chat and shows it inline", async () => {
    mockPostJson.mockResolvedValue({ subagent: { id: "side-1", title: "Side chat" } });
    mockFetchJson.mockResolvedValueOnce({ subagents: [] });
    mockFetchJson.mockResolvedValue({
      subagents: [summary({ id: "side-1", title: "Side chat", origin: "side-chat" })],
    });
    render(<AgentsPanel sessionId="chat-1" />);

    fireEvent.click(await screen.findByRole("button", { name: /new side chat/i }));
    await waitFor(() =>
      expect(mockPostJson).toHaveBeenCalledWith("/api/chat/sessions/chat-1/subagents", {}),
    );

    expect(await screen.findByRole("button", { name: /back to all agents/i })).toBeInTheDocument();
    expect(screen.getByText(/ask about the main chat/i)).toBeInTheDocument();
  });

  it("keeps model-started children on their own pages", async () => {
    mockFetchJson.mockResolvedValue({
      subagents: [summary({ id: "child-1", title: "Check the lock order" })],
    });
    render(<AgentsPanel sessionId="chat-1" />);

    const link = await screen.findByRole("link", { name: /check the lock order/i });
    expect(link).toHaveAttribute("href", "/dashboard/chat/child-1");
  });
});
