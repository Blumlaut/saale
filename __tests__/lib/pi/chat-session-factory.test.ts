import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The factory every chat entry point builds its Pi agent session with.
 *
 * Its contract matters for correctness, not just for tidiness: the tools are
 * only approval-gated if the wrapper is handed to `createPersistentSession`,
 * so a caller that skips it (as `/compact` used to) leaves a pooled session
 * whose tools execute without the user's policy.
 */

const mockFindUnique = vi.fn();
const mockAdminSettingsFindUnique = vi.fn();
const mockUserFindUnique = vi.fn();
const mockCoderProjectFindFirst = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      // a build without an explicit context reads its settings through the
      // context, which ensures the row with an upsert
      upsert: (...args: unknown[]) => mockFindUnique(...args),
    },
    adminSettings: { findUnique: (...args: unknown[]) => mockAdminSettingsFindUnique(...args) },
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    coderProject: { findFirst: (...args: unknown[]) => mockCoderProjectFindFirst(...args) },
  },
}));

const mockResolveApprovalDecisionModel = vi.fn();
vi.mock("@/lib/pi/decision-model", () => ({
  resolveApprovalDecisionModel: (...args: unknown[]) => mockResolveApprovalDecisionModel(...args),
}));

const mockResolveModelForPurpose = vi.fn();
vi.mock("@/lib/pi/model-resolution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pi/model-resolution")>();
  return {
    ...actual,
    resolveModelForPurpose: (...args: unknown[]) => mockResolveModelForPurpose(...args),
  };
});

const mockCreatePersistentSession = vi.fn();
vi.mock("@/lib/sandbox/env", () => ({ listSandboxEnvNames: vi.fn(async () => []) }));

vi.mock("@/lib/pi/persistent-session", () => ({
  createPersistentSession: (...args: unknown[]) => mockCreatePersistentSession(...args),
}));

import {
  createChatAgentSession,
  loadChatUserSettings,
  resolveChatModel,
  type ChatSessionModelConfig,
} from "@/lib/pi/chat-session-factory";

const CHAT: ChatSessionModelConfig = {
  modelProvider: "anthropic",
  modelName: "claude-sonnet-4-5",
  thinkingLevel: "high",
  toolConfig: { terminal: true, memory: false },
  projectId: null,
};

describe("chat session factory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.UPLOADS_DIR = "/tmp/saale-test-uploads";
    const mockModelRuntime = { dispose: vi.fn() };
    mockCreatePersistentSession.mockResolvedValue({
      session: { id: "agent-session" },
      modelRuntime: mockModelRuntime,
    });
    mockResolveApprovalDecisionModel.mockResolvedValue(null);
    mockUserFindUnique.mockResolvedValue({ role: "user" });
    mockAdminSettingsFindUnique.mockResolvedValue(null);
    mockCoderProjectFindFirst.mockResolvedValue({ kind: "code" });
    mockFindUnique.mockResolvedValue({
      agentCustomInstructions: "Be brief.",
      coderCustomInstructions: "Never add a dependency without asking.",
      toolPolicies: { bash: "ask" },
      toolExposure: { email: "codemode", jobs: "direct", not_a_category: "deferred" },
    });
  });

  describe("loadChatUserSettings", () => {
    it("returns the stored instructions, tool policies and exposure", async () => {
      const settings = await loadChatUserSettings("user-1");
      expect(settings.customInstructions).toBe("Be brief.");
      expect(settings.coderCustomInstructions).toBe("Never add a dependency without asking.");
      expect(settings.toolPolicies).toEqual({ bash: "ask" });
      // Unknown categories are dropped and entries at a category's default are
      // stored as absence, so a hand-edited row can never smuggle an invalid
      // exposure into a session.
      expect(settings.toolExposure).toEqual({ jobs: "direct" });
    });

    it("carries the decision model the gate judges Auto calls with", async () => {
      mockResolveApprovalDecisionModel.mockResolvedValue({
        provider: "custom-llamacpp",
        id: "kev",
      });

      const settings = await loadChatUserSettings("user-1");

      expect(settings.approvalDecisionModel).toEqual({ provider: "custom-llamacpp", id: "kev" });
    });

    it("returns nulls when the user has no settings row", async () => {
      mockFindUnique.mockResolvedValue(null);
      const settings = await loadChatUserSettings("user-2");
      expect(settings).toEqual({
        customInstructions: null,
        coderCustomInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        approvalDecisionModel: null,
      });
    });
  });

  describe("resolveChatModel", () => {
    it("prefers the model stored on the chat session", async () => {
      const model = await resolveChatModel("user-1", CHAT);
      expect(model).toEqual({ provider: "anthropic", name: "claude-sonnet-4-5" });
      expect(mockResolveModelForPurpose).not.toHaveBeenCalled();
    });

    it("falls back to the user's default chat model", async () => {
      mockResolveModelForPurpose.mockResolvedValue({ provider: "openai", name: "gpt-6" });
      const model = await resolveChatModel("user-1", {
        modelProvider: null,
        modelName: null,
        projectId: null,
      });
      expect(model).toEqual({ provider: "openai", name: "gpt-6" });
      expect(mockResolveModelForPurpose).toHaveBeenCalledWith(
        "user-1",
        "chat",
        undefined,
        undefined,
      );
    });

    it("resolves the projects purpose for a coder chat without a model of its own", async () => {
      mockResolveModelForPurpose.mockResolvedValue({ provider: "deepseek", name: "ds4.1f" });
      const model = await resolveChatModel("user-1", {
        modelProvider: null,
        modelName: null,
        projectId: "project-1",
      });
      expect(model).toEqual({ provider: "deepseek", name: "ds4.1f" });
      expect(mockResolveModelForPurpose).toHaveBeenCalledWith(
        "user-1",
        "coder",
        undefined,
        undefined,
      );
    });

    it("returns undefined when no model can be resolved", async () => {
      mockResolveModelForPurpose.mockResolvedValue(undefined);
      expect(
        await resolveChatModel("user-1", {
          modelProvider: null,
          modelName: null,
          projectId: null,
        }),
      ).toBeUndefined();
    });
  });

  describe("createChatAgentSession", () => {
    it("forwards the approval channel, prompt, model and tool config", async () => {
      const emitApprovalRequest = vi.fn();

      const created = await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-1",
        chatSession: CHAT,
        customInstructions: "Be brief.",
        toolPolicies: { bash: "ask" },
        toolExposure: { email: "deferred" },
        approvalDecisionModel: { provider: "custom-llamacpp", id: "kev" },
        emitApprovalRequest,
      });

      expect(created.sessionDir).toBe("/tmp/saale-test-uploads/pi_sessions/user-1/chat-1");
      expect(mockCreatePersistentSession).toHaveBeenCalledTimes(1);
      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;

      // The session's gate publishes its approval requests through this
      // channel, and it is fixed when the session is built.
      expect(options.emitApprovalRequest).toBe(emitApprovalRequest);
      expect(options.toolPolicies).toEqual({ bash: "ask" });
      expect(options.toolExposure).toEqual({ email: "deferred" });
      // The gate is built with the session, so the model it asks is fixed here too.
      expect(options.approvalDecisionModel).toEqual({ provider: "custom-llamacpp", id: "kev" });
      expect(options.mcp).toBe(true);
      expect(options.modelProvider).toBe("anthropic");
      expect(options.modelName).toBe("claude-sonnet-4-5");
      expect(options.thinkingLevel).toBe("high");
      expect(options.toolConfig).toMatchObject({ terminal: true, memory: false });
      // A plain chat follows the registry defaults for every unnamed category.
      expect((options.toolConfig as Record<string, boolean>).infra).toBe(true);
      // Saale's own prompt, never Pi's default coding-agent prompt.
      expect(String(options.systemPrompt)).toContain("You are Saale");
      expect(String(options.systemPrompt)).toContain("Be brief.");
      expect(created.session).toBeDefined();
      expect(created.modelRuntime).toEqual({ dispose: expect.any(Function) });
    });

    it("gives a coder chat its own instructions instead of the chat persona", async () => {
      const create = (projectId: string | null, sessionId: string) =>
        createChatAgentSession({
          userId: "user-1",
          sessionId,
          chatSession: { ...CHAT, projectId },
          customInstructions: "Be brief.",
          coderCustomInstructions: "Never add a dependency without asking.",
          toolPolicies: null,
          toolExposure: null,
          emitApprovalRequest: vi.fn(),
        });

      await create("project-1", "chat-coder");
      const coderPrompt = String(
        (mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>).systemPrompt,
      );

      // A coder chat keeps the coder identity and reads the coder instructions
      // only: an instruction meant for a conversation can be wrong for a
      // worktree, which is why the two are separate settings.
      expect(coderPrompt).toContain("Saale's coding agent");
      expect(coderPrompt).toContain("Never add a dependency without asking.");
      expect(coderPrompt).not.toContain("Be brief.");

      await create(null, "chat-plain");
      const chatPrompt = String(
        (mockCreatePersistentSession.mock.calls[1]![0] as Record<string, unknown>).systemPrompt,
      );
      expect(chatPrompt).toContain("Be brief.");
      expect(chatPrompt).not.toContain("Never add a dependency without asking.");
    });

    it("writes the trailer with the chat's own model already filled in", async () => {
      mockAdminSettingsFindUnique.mockResolvedValue({
        commitAttributionEnabled: true,
        commitAttributionText: "",
      });

      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-coder",
        chatSession: {
          ...CHAT,
          projectId: "project-1",
          modelProvider: "openai",
          modelName: "gpt-6",
        },
        customInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const prompt = String(
        (mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>).systemPrompt,
      );
      // The agent copies this line as plain text, so the variables have to be
      // resolved before they reach it: a heredoc does not expand them.
      expect(prompt).toContain("after a blank line: `Co-Authored-By: Saale (gpt-6)`");
      expect(prompt).not.toContain("$SAALE_MODEL");
    });

    it("gives a documents project its own prompt", async () => {
      const create = (sessionId: string) =>
        createChatAgentSession({
          userId: "user-1",
          sessionId,
          chatSession: { ...CHAT, projectId: "project-1" },
          customInstructions: null,
          toolPolicies: null,
          toolExposure: null,
          emitApprovalRequest: vi.fn(),
        });

      mockCoderProjectFindFirst.mockResolvedValue({ kind: "docs" });
      await create("chat-docs");
      const docs = String(
        (mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>).systemPrompt,
      );
      // The folder is not a checkout and holds no app, so the coding identity
      // and the dev-server rules stay out of it.
      expect(docs).toContain("Saale's writing agent");
      expect(docs).toContain("Do not build an application around them");
      expect(docs).not.toContain("Saale's coding agent");
      expect(docs).not.toContain("Ports panel");

      mockCoderProjectFindFirst.mockResolvedValue({ kind: "code" });
      await create("chat-code");
      const code = String(
        (mockCreatePersistentSession.mock.calls[1]![0] as Record<string, unknown>).systemPrompt,
      );
      expect(code).toContain("Saale's coding agent");
      expect(code).toContain("Ports panel");
      expect(code).not.toContain("Do not build an application around them");
    });

    it("hands a coder chat the workspace scope and its own policies", async () => {
      const create = (projectId: string | null) =>
        createChatAgentSession({
          userId: "user-1",
          sessionId: `chat-${projectId ?? "plain"}`,
          chatSession: { ...CHAT, projectId },
          customInstructions: null,
          toolPolicies: { bash: "ask" },
          toolExposure: null,
          emitApprovalRequest: vi.fn(),
        });

      await create("project-1");
      const coder = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      // The gate judges a coder chat's commands by the workspace, and writes and
      // edits stand open: that is the whole difference a coding chat gets.
      expect(coder.commandScope).toBe("workspace");
      expect(coder.toolPolicies).toEqual({ bash: "ask", write: "allow", edit: "allow" });

      await create(null);
      const chat = mockCreatePersistentSession.mock.calls[1]![0] as Record<string, unknown>;
      expect(chat.commandScope).toBeUndefined();
      expect(chat.toolPolicies).toEqual({ bash: "ask" });
    });

    it("gives a coder chat the categories its project turned on", async () => {
      mockCoderProjectFindFirst.mockResolvedValue({
        kind: "code",
        toolConfig: { email: true, terminal: false, calendar: true },
      });

      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-project-tools",
        chatSession: { ...CHAT, projectId: "project-1" },
        customInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      const toolConfig = options.toolConfig as Record<string, boolean>;
      expect(toolConfig.email).toBe(true);
      expect(toolConfig.calendar).toBe(true);
      // the chat's own choices win over the project's
      expect(toolConfig.terminal).toBe(true);
      expect(toolConfig.memory).toBe(false);
    });

    it("keeps a coder chat's file tools off when the user turned them off", async () => {
      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-off",
        chatSession: { ...CHAT, projectId: "project-1" },
        customInstructions: null,
        toolPolicies: { write: "off" },
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      expect(options.toolPolicies).toEqual({ write: "off", edit: "allow" });
    });

    it("gives a subagent its role's policies, never its parent chat's", async () => {
      const create = (agentRole: string, toolPolicies: Record<string, string>) =>
        createChatAgentSession({
          userId: "user-1",
          sessionId: `chat-${agentRole}`,
          // A coder chat, because that is where its writer defaults would leak.
          chatSession: { ...CHAT, projectId: "project-1", agentRole, toolConfig: null },
          customInstructions: null,
          toolPolicies,
          toolExposure: null,
          emitApprovalRequest: vi.fn(),
        });

      await create("scout", { bash: "ask" });
      const scout = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      // The coder chat's `write: allow` must not reach a child: a scout that
      // inherited it could edit the checkout.
      expect(scout.toolPolicies).toEqual({ bash: "ask", write: "off", edit: "off" });
      expect(scout.readOnlyShell).toBe(true);
      // It still works in the parent's checkout.
      expect(scout.commandScope).toBe("workspace");

      await create("worker", { bash: "ask" });
      const worker = mockCreatePersistentSession.mock.calls[1]![0] as Record<string, unknown>;
      expect(worker.toolPolicies).toEqual({ bash: "ask", write: "allow", edit: "allow" });
      expect(worker.readOnlyShell).toBeUndefined();
    });

    it("keeps a scout unable to write when the settings allow writes", async () => {
      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-scout-wide",
        chatSession: { ...CHAT, projectId: "project-1", agentRole: "scout", toolConfig: null },
        customInstructions: null,
        toolPolicies: { write: "allow" },
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      // A user-wide "always allow writes" must not turn a reader into a writer.
      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      expect(options.toolPolicies).toEqual({ write: "off", edit: "off" });
    });

    it("tells a subagent what it is, in a checkout or in a plain chat", async () => {
      const create = (projectId: string | null) =>
        createChatAgentSession({
          userId: "user-1",
          sessionId: "chat-scout-prompt",
          chatSession: { ...CHAT, projectId, agentRole: "scout" },
          customInstructions: null,
          toolPolicies: null,
          toolExposure: null,
          emitApprovalRequest: vi.fn(),
        });

      await create("project-1");
      const coder = String(
        (mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>).systemPrompt,
      );
      expect(coder).toContain("Saale's coding agent");
      expect(coder).toContain("You are a scout.");

      await create(null);
      const chat = String(
        (mockCreatePersistentSession.mock.calls[1]![0] as Record<string, unknown>).systemPrompt,
      );
      expect(chat).toContain("You are a scout.");
    });

    it("drops a category an admin switched off, prompt and tools together", async () => {
      mockAdminSettingsFindUnique.mockResolvedValue({
        featureDefaults: { subagents: false, memory: false },
      });

      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-gated",
        chatSession: { ...CHAT, toolConfig: { terminal: true, subagent: true, memory: true } },
        customInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      expect(options.toolConfig).toMatchObject({ subagent: false, memory: false, terminal: true });
      // The model is not told about a tool it cannot call.
      expect(String(options.systemPrompt)).not.toContain("`subagent` hands a task");
    });

    it("uses the resolved fallback model when the chat has none", async () => {
      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-2",
        chatSession: {
          modelProvider: null,
          modelName: null,
          thinkingLevel: "off",
          toolConfig: null,
          projectId: null,
        },
        model: { provider: "openai", name: "gpt-6" },
        customInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      expect(options.modelProvider).toBe("openai");
      expect(options.modelName).toBe("gpt-6");
      expect(options.toolConfig).toMatchObject({ terminal: true, memory: true, infra: true });
    });

    it("forwards the stored thinking level unchanged for Saale's 'default' setting", async () => {
      // "default" means "no opinion", so the factory must not translate it:
      // `thinkingLevelOption` in createPersistentSession drops it, letting Pi
      // keep the level recorded in the session transcript.
      await createChatAgentSession({
        userId: "user-1",
        sessionId: "chat-3",
        chatSession: { ...CHAT, thinkingLevel: "default" },
        customInstructions: null,
        toolPolicies: null,
        toolExposure: null,
        emitApprovalRequest: vi.fn(),
      });

      const options = mockCreatePersistentSession.mock.calls[0]![0] as Record<string, unknown>;
      expect(options.thinkingLevel).toBe("default");
    });
  });
});
