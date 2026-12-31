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
const mockPostJson = vi.fn();
const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));

vi.mock("@/lib/http", () => ({
  fetchJson: (...args: unknown[]) => mockFetchJson(...args),
  postJson: (...args: unknown[]) => mockPostJson(...args),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));

function subagent(overrides: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    id: "child-1",
    name: "Brisk Otter",
    title: "Check the lock order",
    role: "scout",
    roleLabel: "Scout",
    status: "running",
    activeToolName: "bash",
    messageCount: 3,
    lastActivityAt: new Date().toISOString(),
    href: "/dashboard/coder/project-1/child-1",
    origin: null,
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
        subagent({
          id: "child-2",
          name: "Clever Bison",
          title: "Run the tests",
          roleLabel: "Worker",
          status: "waiting",
        }),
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
    expect(screen.getByText("Brisk Otter · bash")).toBeInTheDocument();
    expect(screen.getByText("Clever Bison · needs you")).toBeInTheDocument();
    expect(mockFetchJson).toHaveBeenCalledWith("/api/chat/sessions/chat-1/subagents");
  });

  it("reads right away in the panel, which has no fold of its own", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });

    render(<SubagentRows sessionId="chat-1" variant="panel" />);

    await waitFor(() => {
      expect(screen.getByText("Check the lock order")).toBeInTheDocument();
    });
    expect(screen.getByText("Brisk Otter · Scout · 3 messages")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /subagents/i })).not.toBeInTheDocument();
  });

  it("asks nothing more once the tab is off screen", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });

    const { rerender } = render(<SubagentRows sessionId="chat-1" variant="panel" />);
    await waitFor(() => expect(mockFetchJson).toHaveBeenCalledTimes(1));

    rerender(<SubagentRows sessionId="chat-1" variant="panel" enabled={false} />);
    expect(mockFetchJson).toHaveBeenCalledTimes(1);
  });

  it("hides the delete menu on a chat the viewer cannot manage", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });

    render(<SubagentRows sessionId="chat-1" variant="panel" canManage={false} />);

    await screen.findByText("Check the lock order");
    expect(screen.queryByRole("button", { name: "Actions for Check the lock order" })).toBeNull();
  });

  it("removes one child from its own row menu, once the box is answered", async () => {
    mockFetchJson.mockResolvedValue({
      subagents: [subagent(), subagent({ id: "child-2", title: "Run the tests", status: "idle" })],
    });
    mockPostJson.mockResolvedValue({ queued: ["child-1"], failed: [] });
    const onCountChange = vi.fn();

    render(<SubagentRows sessionId="chat-1" count={2} defaultOpen onCountChange={onCountChange} />);
    await screen.findByText("Check the lock order");

    fireEvent.click(screen.getByRole("button", { name: "Actions for Check the lock order" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete subagent" }));

    // The menu is the ask, the box is the confirmation.
    expect(await screen.findByText("Delete 1 subagent?")).toBeInTheDocument();
    expect(mockPostJson).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });

    expect(mockPostJson).toHaveBeenCalledWith("/api/chat/sessions/delete", { ids: ["child-1"] });
    await waitFor(() => expect(screen.queryByText("Check the lock order")).not.toBeInTheDocument());
    expect(screen.getByText("Run the tests")).toBeInTheDocument();
    expect(onCountChange).toHaveBeenLastCalledWith(1);
  });

  it("leaves a child that was on screen for the chat that started it", async () => {
    mockFetchJson.mockResolvedValue({ subagents: [subagent()] });
    mockPostJson.mockResolvedValue({ queued: ["child-1"], failed: [] });

    render(
      <SubagentRows
        sessionId="chat-1"
        count={1}
        defaultOpen
        activeSessionId="child-1"
        parentHref="/dashboard/chat/chat-1"
      />,
    );
    await screen.findByText("Check the lock order");

    fireEvent.click(screen.getByRole("button", { name: "Actions for Check the lock order" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete subagent" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    });

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/dashboard/chat/chat-1"));
  });
});
