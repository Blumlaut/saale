// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SubagentRows } from "@/components/chat/subagent-rows";
import { FeaturesProvider } from "@/components/providers/features-provider";
import { defaultFeatures } from "@/lib/permissions/features";
import type { SubagentSummary } from "@/lib/chat/subagents";

/**
 * The child list is read when it is opened, so a sidebar full of chats costs no
 * requests, and again while it is open, so a running child is never stale.
 */

const mockFetchJson = vi.fn();
vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
}));

function subagent(overrides: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    id: "child-1",
    title: "Check the lock order",
    role: "scout",
    roleLabel: "Scout",
    status: "running",
    activeToolName: "bash",
    messageCount: 3,
    lastActivityAt: new Date().toISOString(),
    href: "/dashboard/coder/project-1/child-1",
    ...overrides,
  };
}

describe("the subagent list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchJson.mockResolvedValue({ subagents: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers nothing at all to an account without the feature", () => {
    render(
      <FeaturesProvider features={{ ...defaultFeatures(), subagents: false }}>
        <SubagentRows sessionId="chat-1" count={2} />
      </FeaturesProvider>,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(mockFetchJson).not.toHaveBeenCalled();
  });

  it("stays off the wire until it is opened", () => {
    render(<SubagentRows sessionId="chat-1" count={2} />);

    expect(screen.getByRole("button", { name: /show 2 subagents/i })).toBeInTheDocument();
    expect(mockFetchJson).not.toHaveBeenCalled();
  });

  it("reads the children when opened, and says what each is doing", async () => {
    mockFetchJson.mockResolvedValue({
      subagents: [
        subagent(),
        subagent({ id: "child-2", title: "Run the tests", roleLabel: "Worker", status: "waiting" }),
      ],
    });

    render(<SubagentRows sessionId="chat-1" count={2} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /show 2 subagents/i }));
    });

    await waitFor(() => {
      expect(screen.getByText("Check the lock order")).toBeInTheDocument();
    });
    expect(screen.getByText("Run the tests").closest("a")).toHaveAttribute(
      "href",
      "/dashboard/coder/project-1/child-1",
    );
    // The state sits under the title, where the column has room for it.
    expect(screen.getByText("Scout · bash")).toBeInTheDocument();
    expect(screen.getByText("Worker · needs approval")).toBeInTheDocument();
    expect(mockFetchJson).toHaveBeenCalledWith("/api/chat/sessions/chat-1/subagents");
  });

  it("reads right away in the panel, which has no fold of its own", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });

    render(<SubagentRows sessionId="chat-1" variant="panel" />);

    await waitFor(() => {
      expect(screen.getByText("Check the lock order")).toBeInTheDocument();
    });
    expect(screen.getByText("Scout · 3 messages")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks nothing more once the tab is off screen", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });

    const { rerender } = render(<SubagentRows sessionId="chat-1" variant="panel" />);
    await waitFor(() => expect(mockFetchJson).toHaveBeenCalledTimes(1));

    rerender(<SubagentRows sessionId="chat-1" variant="panel" enabled={false} />);
    expect(mockFetchJson).toHaveBeenCalledTimes(1);
  });
});
