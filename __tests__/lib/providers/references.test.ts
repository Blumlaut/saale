import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  providerKeyFindMany: vi.fn(),
  chatSessionFindMany: vi.fn(),
  chatSessionUpdateMany: vi.fn(),
  queueTaskFindMany: vi.fn(),
  queueTaskUpdateMany: vi.fn(),
  scriptWatcherFindMany: vi.fn(),
  scriptWatcherUpdateMany: vi.fn(),
  coderProjectFindMany: vi.fn(),
  coderProjectUpdateMany: vi.fn(),
  appSettingsFindMany: vi.fn(),
  appSettingsUpdate: vi.fn(),
  adminSettingsFindUnique: vi.fn(),
  adminSettingsUpdate: vi.fn(),
  environmentConfiguredProviders: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    providerApiKey: { findMany: mocks.providerKeyFindMany },
    chatSession: {
      findMany: mocks.chatSessionFindMany,
      updateMany: mocks.chatSessionUpdateMany,
    },
    queueTask: { findMany: mocks.queueTaskFindMany, updateMany: mocks.queueTaskUpdateMany },
    scriptWatcher: {
      findMany: mocks.scriptWatcherFindMany,
      updateMany: mocks.scriptWatcherUpdateMany,
    },
    coderProject: {
      findMany: mocks.coderProjectFindMany,
      updateMany: mocks.coderProjectUpdateMany,
    },
    appSettings: { findMany: mocks.appSettingsFindMany, update: mocks.appSettingsUpdate },
    adminSettings: {
      findUnique: mocks.adminSettingsFindUnique,
      update: mocks.adminSettingsUpdate,
    },
  },
}));

vi.mock("@/lib/pi/agent-pool", () => ({
  evictUserSessions: vi.fn(),
  evictAllSessions: vi.fn(),
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    set: async () => "OK",
    del: async () => 1,
    eval: async () => 1,
  }),
}));

vi.mock("@/lib/providers/environment", () => ({
  environmentConfiguredProviders: mocks.environmentConfiguredProviders,
}));

import {
  clearProviderModelReferences,
  pruneStaleProviderReferences,
} from "@/lib/providers/references";

/** The columns the cleanup selects off an AppSettings row. */
function appRow(overrides: Record<string, unknown> = {}) {
  return {
    userId: "user-1",
    defaultModelProvider: "anthropic",
    defaultModelName: "claude-sonnet-4",
    purposeModelOverrides: {
      chat: { provider: "anthropic", model: "claude-sonnet-4" },
      email_draft: { provider: "openai", model: "gpt-5" },
    },
    disabledModels: ["anthropic:claude-sonnet-4", "openai:gpt-5"],
    approvalDecisionModel: "anthropic:claude-sonnet-4",
    imageModel: "openai:dall-e",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.providerKeyFindMany.mockResolvedValue([]);
  mocks.chatSessionFindMany.mockResolvedValue([]);
  mocks.chatSessionUpdateMany.mockResolvedValue({ count: 1 });
  mocks.queueTaskFindMany.mockResolvedValue([]);
  mocks.queueTaskUpdateMany.mockResolvedValue({ count: 1 });
  mocks.scriptWatcherFindMany.mockResolvedValue([]);
  mocks.scriptWatcherUpdateMany.mockResolvedValue({ count: 1 });
  mocks.coderProjectFindMany.mockResolvedValue([]);
  mocks.coderProjectUpdateMany.mockResolvedValue({ count: 1 });
  mocks.appSettingsFindMany.mockResolvedValue([]);
  mocks.appSettingsUpdate.mockResolvedValue({});
  mocks.adminSettingsFindUnique.mockResolvedValue(null);
  mocks.adminSettingsUpdate.mockResolvedValue({});
  mocks.environmentConfiguredProviders.mockResolvedValue(new Set<string>());
});

describe("clearProviderModelReferences", () => {
  it("clears one account's chats, jobs, automations and settings for the provider", async () => {
    mocks.appSettingsFindMany.mockResolvedValue([appRow()]);

    await clearProviderModelReferences("anthropic", { userIds: ["user-1"] });

    expect(mocks.chatSessionUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, modelProvider: "anthropic" },
      data: { modelProvider: null, modelName: null },
    });
    expect(mocks.queueTaskUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, modelId: { startsWith: "anthropic:" } },
      data: { modelId: null },
    });
    expect(mocks.scriptWatcherUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, modelId: { startsWith: "anthropic:" } },
      data: { modelId: null },
    });
    expect(mocks.coderProjectUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, triageModel: { startsWith: "anthropic:" } },
      data: { triageModel: null },
    });

    expect(mocks.appSettingsFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: { in: ["user-1"] } } }),
    );
    expect(mocks.appSettingsUpdate).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      data: {
        defaultModelProvider: "",
        defaultModelName: "",
        purposeModelOverrides: { email_draft: { provider: "openai", model: "gpt-5" } },
        disabledModels: ["openai:gpt-5"],
        approvalDecisionModel: null,
      },
    });
    expect(mocks.adminSettingsFindUnique).not.toHaveBeenCalled();
  });

  it("leaves accounts with their own credential alone when the global provider goes", async () => {
    mocks.appSettingsFindMany.mockResolvedValue([appRow()]);
    mocks.adminSettingsFindUnique.mockResolvedValue({
      globalModelProvider: "anthropic",
      globalModelName: "claude-sonnet-4",
      approvalDecisionModel: "anthropic:claude-sonnet-4",
      imageModel: "openai:dall-e",
      globalProviderModels: {
        anthropic: { enabled: true },
        openai: { enabled: true, models: ["gpt-5"] },
      },
    });

    await clearProviderModelReferences("anthropic", { keepUserIds: ["user-own"], admin: true });

    expect(mocks.chatSessionUpdateMany).toHaveBeenCalledWith({
      where: { userId: { notIn: ["user-own"] }, modelProvider: "anthropic" },
      data: { modelProvider: null, modelName: null },
    });
    expect(mocks.appSettingsFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: { notIn: ["user-own"] } } }),
    );
    expect(mocks.adminSettingsUpdate).toHaveBeenCalledWith({
      where: { id: "global" },
      data: {
        globalModelProvider: "",
        globalModelName: "",
        approvalDecisionModel: null,
        globalProviderModels: { openai: { enabled: true, models: ["gpt-5"] } },
      },
    });
  });

  it("writes nothing when the provider is not referenced anywhere", async () => {
    mocks.appSettingsFindMany.mockResolvedValue([
      appRow({
        defaultModelProvider: "openai",
        defaultModelName: "gpt-5",
        purposeModelOverrides: { chat: { provider: "openai", model: "gpt-5" } },
        disabledModels: ["openai:gpt-5"],
        approvalDecisionModel: "openai:gpt-5",
        imageModel: "openai:dall-e",
      }),
    ]);
    mocks.adminSettingsFindUnique.mockResolvedValue({
      globalModelProvider: "openai",
      globalModelName: "gpt-5",
      approvalDecisionModel: null,
      imageModel: null,
      globalProviderModels: { openai: { enabled: true } },
    });

    await clearProviderModelReferences("anthropic", { admin: true });

    expect(mocks.appSettingsUpdate).not.toHaveBeenCalled();
    expect(mocks.adminSettingsUpdate).not.toHaveBeenCalled();
  });
});

describe("pruneStaleProviderReferences", () => {
  it("clears references left by a provider removed before this cleanup existed", async () => {
    mocks.providerKeyFindMany.mockResolvedValue([{ userId: "user-1", provider: "openai" }]);
    mocks.chatSessionFindMany.mockResolvedValue([{ userId: "user-1", modelProvider: "anthropic" }]);
    mocks.queueTaskFindMany.mockResolvedValue([
      { userId: "user-1", modelId: "anthropic:claude-sonnet-4" },
    ]);
    mocks.appSettingsFindMany.mockResolvedValue([appRow()]);

    const cleared = await pruneStaleProviderReferences();

    expect(cleared).toEqual(["anthropic"]);
    expect(mocks.chatSessionUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, modelProvider: "anthropic" },
      data: { modelProvider: null, modelName: null },
    });
    expect(mocks.queueTaskUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-1"] }, modelId: { startsWith: "anthropic:" } },
      data: { modelId: null },
    });
    expect(mocks.appSettingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1" } }),
    );
  });

  it("keeps providers the account owns, inherits globally, or gets from the environment", async () => {
    mocks.providerKeyFindMany.mockResolvedValue([
      { userId: null, provider: "openai" },
      { userId: "user-1", provider: "anthropic" },
    ]);
    mocks.environmentConfiguredProviders.mockResolvedValue(new Set(["groq"]));
    mocks.chatSessionFindMany.mockResolvedValue([
      { userId: "user-1", modelProvider: "anthropic" },
      { userId: "user-1", modelProvider: "groq" },
      { userId: "user-2", modelProvider: "openai" },
      { userId: "user-2", modelProvider: "anthropic" },
    ]);

    const cleared = await pruneStaleProviderReferences();

    // user-2 never had anthropic, so only that chat reference goes.
    expect(cleared).toEqual(["anthropic"]);
    expect(mocks.chatSessionUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.chatSessionUpdateMany).toHaveBeenCalledWith({
      where: { userId: { in: ["user-2"] }, modelProvider: "anthropic" },
      data: { modelProvider: null, modelName: null },
    });
  });

  it("clears stale instance defaults and provider switches", async () => {
    mocks.providerKeyFindMany.mockResolvedValue([{ userId: null, provider: "openai" }]);
    mocks.adminSettingsFindUnique.mockResolvedValue({
      globalModelProvider: "anthropic",
      globalModelName: "claude-sonnet-4",
      approvalDecisionModel: "anthropic:claude-sonnet-4",
      imageModel: "openai:dall-e",
      globalProviderModels: {
        anthropic: { enabled: true },
        openai: { enabled: true },
      },
    });

    const cleared = await pruneStaleProviderReferences();

    expect(cleared).toEqual(["anthropic"]);
    expect(mocks.adminSettingsUpdate).toHaveBeenCalledWith({
      where: { id: "global" },
      data: {
        globalModelProvider: "",
        globalModelName: "",
        approvalDecisionModel: null,
        globalProviderModels: { openai: { enabled: true } },
      },
    });
  });
});
