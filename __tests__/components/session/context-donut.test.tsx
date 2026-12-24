// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";

import { ContextDonut } from "@/components/session/context-donut";
import type { TurnStats } from "@/lib/pi/turn-stats";

const TURN: TurnStats = {
  model: { provider: "anthropic", name: "claude-sonnet-4.5" },
  tokens: { input: 18420, output: 1240, cacheRead: 9100, cacheWrite: 2100 },
  cost: 0.0842,
  costFromProvider: true,
  context: {
    tokens: 61200,
    window: 200000,
    parts: { systemPrompt: 4200, tools: 24800, userMessages: 14900, responses: 17300 },
  },
};

describe("ContextDonut", () => {
  it("shows how full the context is, in words, with no token table", () => {
    render(<ContextDonut turns={[TURN]} />);

    expect(screen.getByText("31%")).toBeTruthy();
    expect(screen.getByText("claude-sonnet-4.5")).toBeTruthy();
    expect(screen.getByText("$0.0842 so far")).toBeTruthy();
    expect(screen.getByLabelText("Context 31% full")).toBeTruthy();
    // No legend at all: the donut is the whole story.
    expect(screen.queryByText("Your messages")).toBeNull();
    expect(screen.queryByText("24%")).toBeNull();
    expect(screen.queryByText("24.8K")).toBeNull();
    expect(screen.queryByText("18.4K")).toBeNull();
  });

  it("says nothing when no turn has reported", () => {
    const { container } = render(<ContextDonut turns={[]} />);
    expect(container.firstChild).toBeNull();
  });
});
