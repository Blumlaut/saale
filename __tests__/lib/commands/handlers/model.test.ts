import { describe, it, expect, vi, beforeEach } from "vitest";

const hoisted = vi.hoisted(() => ({
  findSession: vi.fn(),
  buildModelRuntime: vi.fn(),
  setChatSessionModel: vi.fn(),
  clearChatSessionModel: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { chatSession: { findFirst: hoisted.findSession } },
}));
vi.mock("@/lib/pi/models", () => ({ buildModelRuntime: hoisted.buildModelRuntime }));
vi.mock("@/lib/chat/session-model", () => ({
  setChatSessionModel: hoisted.setChatSessionModel,
  clearChatSessionModel: hoisted.clearChatSessionModel,
}));

import { modelHandler } from "@/lib/commands/handlers/model";
import { webContext } from "../../../helpers/command-context";

/** `/model`. pins a chat's own pick, or hands it back to Settings. */
describe("/model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.findSession.mockResolvedValue({
      modelProvider: "anthropic",
      modelName: "claude-opus-4",
    });
    hoisted.buildModelRuntime.mockResolvedValue({
      models: [
        { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4" },
        { provider: "anthropic", id: "claude-opus-4", name: "Claude Opus 4" },
      ],
    });
  });

  it("pins the chosen model on the chat", async () => {
    const outcome = await modelHandler.run(
      webContext("model", "name:anthropic:claude-sonnet-4"),
      "anthropic:claude-sonnet-4",
    );

    expect(hoisted.setChatSessionModel).toHaveBeenCalledWith({
      userId: "user-1",
      sessionId: "session-1",
      provider: "anthropic",
      name: "claude-sonnet-4",
    });
    expect(outcome).toEqual({
      message: "Model set to anthropic:claude-sonnet-4.",
      tone: "success",
      refresh: "messages",
    });
  });

  it("hands the chat back to the default in Settings", async () => {
    const outcome = await modelHandler.run(webContext("model", "name:default"), "default");

    expect(hoisted.clearChatSessionModel).toHaveBeenCalledWith({
      userId: "user-1",
      sessionId: "session-1",
    });
    expect(hoisted.setChatSessionModel).not.toHaveBeenCalled();
    expect(outcome.message).toBe("This chat follows your default model.");
  });

  it("refuses a value that is no model reference", async () => {
    const outcome = await modelHandler.run(webContext("model", "name:nonsense"), "nonsense");

    expect(outcome.tone).toBe("error");
    expect(hoisted.setChatSessionModel).not.toHaveBeenCalled();
  });

  it("offers Default first and marks the chat's own pick", async () => {
    const prompt = await modelHandler.prepare!(webContext("model"));

    expect(prompt.options[0]).toEqual({ value: "default", label: "Default (from Settings)" });
    expect(
      prompt.options.find((option) => option.value === "anthropic:claude-opus-4")?.current,
    ).toBe(true);
  });

  it("marks Default as current for a chat that picked no model", async () => {
    hoisted.findSession.mockResolvedValue({ modelProvider: null, modelName: null });

    const prompt = await modelHandler.prepare!(webContext("model"));

    expect(prompt.options[0]?.current).toBe(true);
    expect(prompt.options.some((option) => option.value !== "default" && option.current)).toBe(
      false,
    );
  });
});
