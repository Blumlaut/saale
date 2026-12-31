import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindFirst = vi.fn();
const mockCreate = vi.fn();
const mockLoadTools = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    chatSession: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      create: (...args: unknown[]) => mockCreate(...args),
    },
  },
}));
vi.mock("@/lib/chat/tool-config", () => ({
  loadChatToolConfigState: (...args: unknown[]) => mockLoadTools(...args),
}));

import type { SideChatError } from "@/lib/chat/create-side-chat";
import { createSideChat } from "@/lib/chat/create-side-chat";

const parent = {
  id: "parent-1",
  projectId: "project-1",
  modelProvider: "anthropic",
  modelName: "claude-test",
  thinkingLevel: "medium",
  parentSessionId: null,
  runDepth: 0,
  toolConfig: null,
};

describe("createSideChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindFirst.mockResolvedValue(parent);
    mockLoadTools.mockResolvedValue({ effective: { subagent: true } });
    mockCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: "child-1",
      title: args.data.title,
      createdAt: new Date("2025-01-01"),
    }));
  });

  it("creates a scout child that inherits the parent model and project", async () => {
    const child = await createSideChat("user-1", "parent-1");

    expect(child).toMatchObject({ id: "child-1", title: "Side chat" });
    const data = mockCreate.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data).toMatchObject({
      userId: "user-1",
      parentSessionId: "parent-1",
      agentRole: "scout",
      runDepth: 1,
      origin: "side-chat",
      projectId: "project-1",
      modelProvider: "anthropic",
      modelName: "claude-test",
      thinkingLevel: "medium",
    });
  });

  it("refuses when subagents are switched off for the chat", async () => {
    mockLoadTools.mockResolvedValue({ effective: { subagent: false } });

    await expect(createSideChat("user-1", "parent-1")).rejects.toMatchObject({
      status: 403,
    } satisfies Partial<SideChatError>);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("refuses a child of a child", async () => {
    mockFindFirst.mockResolvedValue({ ...parent, parentSessionId: "grandparent" });

    await expect(createSideChat("user-1", "parent-1")).rejects.toMatchObject({ status: 409 });
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
