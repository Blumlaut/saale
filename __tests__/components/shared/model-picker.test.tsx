// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

// The list is not what this covers, so the popover's parts render inline.
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children, ...props }: { children: React.ReactNode }) => (
    <div {...props}>{children}</div>
  ),
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children, open }: { children: React.ReactNode; open?: boolean }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/use-thinking-levels", () => ({
  useModelThinkingLevels: () => ({
    levels: ["off", "low", "medium", "high", "xhigh"],
    reasoning: true,
    clampedLevel: null,
    unsupported: false,
  }),
}));

const { mockFetchJson } = vi.hoisted(() => ({ mockFetchJson: vi.fn() }));
vi.mock("@/lib/http", () => ({ fetchJson: mockFetchJson }));

import { ModelPicker } from "@/components/shared/model-picker";
import { invalidateModelLists } from "@/lib/model-list-cache";

/**
 * The trigger names the model that will answer. A chat with no pick of its own
 * runs on the default, and the header has to say which one that is.
 */

const MODELS = {
  providers: [{ id: "anthropic", name: "Anthropic" }],
  models: {
    anthropic: [
      { id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true },
      { id: "claude-haiku-4", name: "Claude Haiku 4" },
    ],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  // The list is shared across pickers, so each case starts without one.
  invalidateModelLists();
  mockFetchJson.mockResolvedValue(MODELS);
});

describe("ModelPicker", () => {
  it("names the model that applies while nothing is picked", async () => {
    render(<ModelPicker value="" onChange={() => {}} fallback="anthropic/claude-sonnet-4" />);

    await waitFor(() =>
      expect(screen.getByTitle("Default: Claude Sonnet 4")).toHaveTextContent("Claude Sonnet 4"),
    );
  });

  it("keeps saying the picker has no model when there is no default either", async () => {
    render(<ModelPicker value="" onChange={() => {}} placeholder="No Model" />);

    await waitFor(() => expect(screen.getByText("No Model")).toBeInTheDocument());
  });

  it("prefers the picked model over the default", async () => {
    render(
      <ModelPicker
        value="anthropic/claude-sonnet-4"
        onChange={() => {}}
        fallback="anthropic/claude-sonnet-4"
        placeholder="No Model"
      />,
    );

    // The trigger and the row it selects share the name, and the trigger comes first.
    const [trigger] = await waitFor(() => screen.getAllByTitle("Claude Sonnet 4"));
    expect(trigger).toHaveTextContent("Claude Sonnet 4");
    expect(screen.queryByText("No Model")).not.toBeInTheDocument();
  });

  it("names a default the list does not carry", async () => {
    render(<ModelPicker value="" onChange={() => {}} fallback="ollama/qwen3-coder" />);

    await waitFor(() =>
      expect(screen.getByTitle("Default: qwen3-coder")).toHaveTextContent("qwen3-coder"),
    );
  });

  // The setting is live even when the endpoint stopped serving the model, so the
  // placeholder would say nothing is picked.
  it("names a picked model the list does not carry", async () => {
    render(<ModelPicker value="ollama/qwen3-coder" onChange={() => {}} placeholder="No Model" />);

    await waitFor(() => expect(screen.getByTitle("qwen3-coder")).toHaveTextContent("qwen3-coder"));
    expect(screen.queryByText("No Model")).not.toBeInTheDocument();
  });

  it("shows the current effort beside a reasoning model when the thinking controls are given", async () => {
    render(
      <ModelPicker
        value="anthropic/claude-sonnet-4"
        onChange={() => {}}
        thinkingLevel="medium"
        onThinkingChange={() => {}}
      />,
    );

    await waitFor(() => expect(screen.getByText("Medium")).toBeInTheDocument());
    expect(screen.getByTitle("Change thinking effort")).toHaveTextContent("Medium");
  });

  // "Default" on every reasoning row reads as the default model, not as the
  // effort the model keeps.
  it("keeps the effort control unworded at the model's own level", async () => {
    render(
      <ModelPicker
        value=""
        onChange={() => {}}
        thinkingLevel="default"
        onThinkingChange={() => {}}
      />,
    );

    await waitFor(() => expect(screen.getByTitle("Change thinking effort")).toBeInTheDocument());
    expect(screen.getByTitle("Change thinking effort")).toHaveTextContent("");
    expect(screen.queryByText("Default")).not.toBeInTheDocument();
  });

  it("names a chosen level beside the effort control", async () => {
    render(
      <ModelPicker value="" onChange={() => {}} thinkingLevel="high" onThinkingChange={() => {}} />,
    );

    await waitFor(() =>
      expect(screen.getByTitle("Change thinking effort")).toHaveTextContent("High"),
    );
  });

  it("opens the effort dialog from the label and applies model and effort together", async () => {
    const onChange = vi.fn();
    const onThinkingChange = vi.fn();
    render(
      <ModelPicker
        value=""
        onChange={onChange}
        thinkingLevel="medium"
        onThinkingChange={onThinkingChange}
      />,
    );

    await waitFor(() => expect(screen.getByTitle("Change thinking effort")).toBeInTheDocument());
    fireEvent.click(screen.getByTitle("Change thinking effort"));
    expect(screen.getByText("Thinking effort")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "High" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith("anthropic/claude-sonnet-4");
    expect(onThinkingChange).toHaveBeenCalledWith("high");
  });

  it("changing effort on the picked model leaves the model alone", async () => {
    const onChange = vi.fn();
    const onThinkingChange = vi.fn();
    render(
      <ModelPicker
        value="anthropic/claude-sonnet-4"
        onChange={onChange}
        thinkingLevel="medium"
        onThinkingChange={onThinkingChange}
      />,
    );

    await waitFor(() => expect(screen.getByTitle("Change thinking effort")).toBeInTheDocument());
    fireEvent.click(screen.getByTitle("Change thinking effort"));
    fireEvent.click(screen.getByRole("button", { name: "Low" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(onThinkingChange).toHaveBeenCalledWith("low");
  });

  it("a plain model has no effort label", async () => {
    render(
      <ModelPicker
        value=""
        onChange={() => {}}
        thinkingLevel="medium"
        onThinkingChange={() => {}}
      />,
    );

    await waitFor(() => expect(screen.getByText("Claude Haiku 4")).toBeInTheDocument());
    expect(screen.getAllByTitle("Change thinking effort")).toHaveLength(1);
  });

  it("clears the pick through the Default row that names what answers instead", async () => {
    const onChange = vi.fn();
    render(
      <ModelPicker
        value="anthropic/claude-haiku-4"
        onChange={onChange}
        fallback="anthropic/claude-sonnet-4"
        allowDefault
      />,
    );

    await waitFor(() => expect(screen.getByText("Default")).toBeInTheDocument());
    const row = screen.getByText("Default").closest("button")!;
    expect(row).toHaveTextContent("Claude Sonnet 4");

    fireEvent.click(row);
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("offers no Default row unless the picker asks for one", async () => {
    render(<ModelPicker value="" onChange={() => {}} fallback="anthropic/claude-sonnet-4" />);

    await waitFor(() => expect(screen.getAllByTitle("Claude Sonnet 4").length).toBeGreaterThan(0));
    expect(screen.queryByText("Default")).not.toBeInTheDocument();
  });

  it("names the model to a screen reader when only the icon is drawn", async () => {
    render(
      <ModelPicker
        value=""
        onChange={() => {}}
        fallback="anthropic/claude-sonnet-4"
        hideLabelWhenNarrow
      />,
    );

    await waitFor(() => expect(screen.getByLabelText("Model: Claude Sonnet 4")).toBeTruthy());
  });
});
