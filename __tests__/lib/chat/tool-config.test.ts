import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFeatures, type FeatureMap } from "@/lib/permissions/features";

const mocks = vi.hoisted(() => ({
  appSettings: vi.fn(),
  coderProject: vi.fn(),
  features: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: { findUnique: mocks.appSettings },
    coderProject: { findFirst: mocks.coderProject },
  },
}));

vi.mock("@/lib/permissions/feature-access", () => ({
  loadUserFeatures: mocks.features,
}));

import { loadChatToolConfigState } from "@/lib/chat/tool-config";

const ALL_ON = { ...defaultFeatures() } as FeatureMap;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.appSettings.mockResolvedValue(null);
  mocks.coderProject.mockResolvedValue(null);
  mocks.features.mockResolvedValue(ALL_ON);
});

describe("loadChatToolConfigState", () => {
  it("turns on a category the project enabled for its chats", async () => {
    mocks.coderProject.mockResolvedValue({ toolConfig: { infra: true } });

    const state = await loadChatToolConfigState("user-1", {
      projectId: "project-1",
      toolConfig: null,
    });

    expect(state.effective.infra).toBe(true);
    expect(state.base.infra).toBe(true);
    expect(state.overrides).toEqual({});
  });

  it("lets a chat's own switch beat its project's", async () => {
    mocks.coderProject.mockResolvedValue({ toolConfig: { infra: true } });

    const state = await loadChatToolConfigState("user-1", {
      projectId: "project-1",
      toolConfig: { infra: false },
    });

    expect(state.effective.infra).toBe(false);
    expect(state.base.infra).toBe(true);
  });

  it("lets a project's switch beat the account's project default", async () => {
    mocks.appSettings.mockResolvedValue({ coderToolConfig: { infra: true } });
    mocks.coderProject.mockResolvedValue({ toolConfig: { infra: false } });

    const state = await loadChatToolConfigState("user-1", {
      projectId: "project-1",
      toolConfig: null,
    });

    expect(state.effective.infra).toBe(false);
  });

  it("uses the account's project default when the project names nothing", async () => {
    mocks.appSettings.mockResolvedValue({ coderToolConfig: { infra: true } });
    mocks.coderProject.mockResolvedValue({ toolConfig: {} });

    const state = await loadChatToolConfigState("user-1", {
      projectId: "project-1",
      toolConfig: null,
    });

    expect(state.effective.infra).toBe(true);
  });

  it("uses the account's chat default for a plain chat", async () => {
    mocks.appSettings.mockResolvedValue({ defaultToolConfig: { infra: false, email: true } });

    const state = await loadChatToolConfigState("user-1", {
      projectId: null,
      toolConfig: null,
    });

    expect(state.effective.infra).toBe(false);
    expect(state.effective.email).toBe(true);
  });

  it("drops a category whose feature an admin switched off", async () => {
    mocks.coderProject.mockResolvedValue({ toolConfig: { infra: true } });
    mocks.features.mockResolvedValue({ ...ALL_ON, infra: false });

    const state = await loadChatToolConfigState("user-1", {
      projectId: "project-1",
      toolConfig: { infra: true },
    });

    expect(state.base.infra).toBe(true);
    expect(state.effective.infra).toBe(false);
  });
});
