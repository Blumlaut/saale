import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLoadCheckout = vi.fn();
vi.mock("@/lib/coder/checkout", () => ({
  loadChatCheckout: (...args: unknown[]) => mockLoadCheckout(...args),
}));

const mockProjectFindFirst = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: { coderProject: { findFirst: (...args: unknown[]) => mockProjectFindFirst(...args) } },
}));

import { chatPromptDirectory } from "@/lib/prompts/project";

const CHAT = { id: "chat-1", projectId: "project-1" };

describe("chatPromptDirectory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SANDBOX_WORKSPACES_DIR", "/w");
  });

  it("uses the chat's checkout, including a worktree that predates its id", async () => {
    mockLoadCheckout.mockResolvedValue({ path: "worktrees/saale/c-old-id", mode: "worktree" });

    expect(await chatPromptDirectory("user-1", CHAT)).toMatch(/\/worktrees\/saale\/c-old-id$/);
    expect(mockProjectFindFirst).not.toHaveBeenCalled();
  });

  it("uses the project's checkout in repo mode", async () => {
    mockLoadCheckout.mockResolvedValue({ path: "projects/saale", mode: "repo" });

    expect(await chatPromptDirectory("user-1", CHAT)).toMatch(/\/projects\/saale$/);
  });

  it("falls back to the derived worktree before the first message", async () => {
    mockLoadCheckout.mockResolvedValue(null);
    mockProjectFindFirst.mockResolvedValue({ slug: "saale" });

    expect(await chatPromptDirectory("user-1", CHAT)).toMatch(/\/worktrees\/saale\/c-chat1$/);
  });
});
