// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Running one issue's triage.
 *
 * The scout chat, the model and the database are stubbed: what matters is the
 * row the rail reads while the chat runs, the reading written into it, the time
 * limit that stops a stuck chat, and that the chat is removed afterwards.
 */

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  update: vi.fn(),
  createChat: vi.fn(),
  deleteChat: vi.fn(),
  respond: vi.fn(),
  resolveModel: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    coderIssueTriage: { upsert: mocks.upsert, update: mocks.update },
  },
}));

vi.mock("@/lib/chat/create-session", () => ({ createChatSessionRow: mocks.createChat }));

vi.mock("@/lib/chat/delete-session", () => ({ deleteChatSession: mocks.deleteChat }));

vi.mock("@/lib/chat/respond-in-chat", () => ({ respondInChat: mocks.respond }));

vi.mock("@/lib/pi/model-resolution", () => ({ resolveModelForPurpose: mocks.resolveModel }));

import { startTriage } from "@/lib/coder/issue-triage";
import type { PromptThread } from "@/lib/coder/issue-triage-rules";
import { READ_ONLY_CHECKOUT_TOOL_CONFIG } from "@/lib/pi/subagent-roles";

const USER = "user-1";
const PROJECT = {
  id: "project-1",
  triageModel: "anthropic:claude-opus-4",
  triageTimeoutMinutes: 15,
};
const CHAT_ID = "chat-1";
const THREAD: PromptThread = {
  number: 12,
  kind: "issue",
  title: "Crash on save",
  body: "It crashes.",
  labels: ["bug"],
  author: "ann",
  url: "https://github.com/acme/saale/issues/12",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

const ANSWER = JSON.stringify({
  summary: "Saving with no session crashes.",
  category: "bug",
  severity: "high",
  files: ["src/save.ts"],
  approach: "Guard the null session.",
});

function turn(reply: string) {
  return { sessionId: CHAT_ID, title: "Triage #12", reply, answered: true, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.upsert.mockResolvedValue({});
  mocks.update.mockResolvedValue({});
  mocks.createChat.mockResolvedValue({ id: CHAT_ID, title: "Triage #12", createdAt: new Date() });
  mocks.deleteChat.mockResolvedValue({ title: "Triage #12" });
  mocks.resolveModel.mockResolvedValue({ provider: "anthropic", name: "claude-opus-4" });
  mocks.respond.mockResolvedValue(turn(ANSWER));
});

describe("startTriage", () => {
  it("starts a read-only scout chat, records its reading and removes the chat", async () => {
    await expect(startTriage(USER, PROJECT, THREAD)).resolves.toBe(true);

    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          projectId_kind_number: { projectId: "project-1", kind: "issue", number: 12 },
          project: { userId: USER },
        },
        create: expect.objectContaining({ status: "pending", model: "anthropic:claude-opus-4" }),
      }),
    );

    await vi.waitFor(() => expect(mocks.deleteChat).toHaveBeenCalled());
    expect(mocks.createChat).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({
        title: "Triage #12: Crash on save",
        origin: "triage",
        projectId: "project-1",
        agentRole: "scout",
        toolConfig: READ_ONLY_CHECKOUT_TOOL_CONFIG,
        modelProvider: "anthropic",
        modelName: "claude-opus-4",
      }),
    );
    expect(mocks.respond).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER,
        sessionId: CHAT_ID,
        message: expect.stringContaining("Issue #12: Crash on save"),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(mocks.update).toHaveBeenCalledWith({
      where: {
        projectId_kind_number: { projectId: "project-1", kind: "issue", number: 12 },
        project: { userId: USER },
      },
      data: expect.objectContaining({
        status: "done",
        model: "anthropic:claude-opus-4",
        error: null,
        result: expect.objectContaining({ summary: "Saving with no session crashes." }),
      }),
    });
    expect(mocks.deleteChat).toHaveBeenCalledWith(USER, CHAT_ID);
  });

  it("does not ask twice while a reading is in flight", async () => {
    let finish: (value: ReturnType<typeof turn>) => void = () => {};
    mocks.respond.mockReturnValue(
      new Promise<ReturnType<typeof turn>>((resolve) => (finish = resolve)),
    );

    await expect(startTriage(USER, PROJECT, THREAD)).resolves.toBe(true);
    await expect(startTriage(USER, PROJECT, THREAD)).resolves.toBe(false);

    expect(mocks.respond).toHaveBeenCalledTimes(1);
    finish(turn(ANSWER));
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.deleteChat).toHaveBeenCalledWith(USER, CHAT_ID);
  });

  it("records an answer that is not a triage as a failure and removes the chat", async () => {
    mocks.respond.mockResolvedValue(turn("I think it is a bug in the save path."));

    await startTriage(USER, PROJECT, THREAD);

    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "error",
          error: expect.stringContaining("did not answer with a triage"),
        }),
      }),
    );
    expect(mocks.deleteChat).toHaveBeenCalledWith(USER, CHAT_ID);
  });

  it("records a model failure with its message", async () => {
    mocks.respond.mockRejectedValue(new Error("provider down"));

    await startTriage(USER, PROJECT, THREAD);

    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "error", error: "provider down" }),
      }),
    );
    expect(mocks.deleteChat).toHaveBeenCalledWith(USER, CHAT_ID);
  });

  it("stops the chat at the project's time limit", async () => {
    mocks.respond.mockImplementation(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    await startTriage(USER, { ...PROJECT, triageTimeoutMinutes: 0.001 }, THREAD);

    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "error",
          error: expect.stringContaining("and was stopped"),
        }),
      }),
    );
    expect(mocks.deleteChat).toHaveBeenCalledWith(USER, CHAT_ID);
  });

  it("records a failure without starting a chat when no model resolves", async () => {
    mocks.resolveModel.mockResolvedValue(undefined);

    await startTriage(USER, PROJECT, THREAD);

    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "error",
          error: expect.stringContaining("No model is set"),
        }),
      }),
    );
    expect(mocks.createChat).not.toHaveBeenCalled();
    expect(mocks.deleteChat).not.toHaveBeenCalled();
  });
});
