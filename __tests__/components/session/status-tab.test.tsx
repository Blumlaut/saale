// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";

import { SessionStatusTab } from "@/components/session/status-tab";
import type { Message } from "@/components/chat/types";

function message(overrides: Partial<Message>): Message {
  return {
    id: "m",
    role: "user",
    content: "",
    thinking: undefined,
    toolCalls: [],
    parentMessageId: undefined,
    createdAt: "2026-01-01T00:00:00.000Z",
    attachments: [],
    ...overrides,
  };
}

describe("SessionStatusTab: the quiet line", () => {
  it("says how many messages and when the chat was last active", () => {
    render(
      <SessionStatusTab
        turns={[]}
        messages={[
          message({ id: "1" }),
          message({ id: "2", role: "compaction", createdAt: "2026-01-02T00:00:00.000Z" }),
          message({ id: "3", role: "assistant", createdAt: "2026-01-03T00:00:00.000Z" }),
        ]}
        automations={null}
      />,
    );

    expect(screen.getByText(/3 messages · Last active/)).toBeTruthy();
    expect(screen.getByText(/Compacted 1 time/)).toBeTruthy();
  });

  it("shows nothing extra when no transcript is passed", () => {
    render(<SessionStatusTab turns={[]} automations={null} />);
    expect(screen.queryByText(/messages · Last active/)).toBeNull();
  });
});
