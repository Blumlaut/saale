import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Whose credential a provider row is shown against.
 *
 * The provider list lets a user sign in to a provider their admin already
 * configured, so the flag that says "this is the admin's account" has to be
 * right: true while the credential is inherited, false the moment the user has
 * one of their own.
 */

const { mockFindMany, mockBuildRuntime } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockBuildRuntime: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { providerApiKey: { findMany: mockFindMany } },
}));

vi.mock("@/lib/pi/models", () => ({
  buildModelRuntime: mockBuildRuntime,
  buildGlobalModelRuntime: mockBuildRuntime,
  fetchOpenAIModels: vi.fn(),
}));

import { listConfiguredProviders } from "@/lib/providers/configured";

const PROVIDER = {
  id: "opencode-go",
  name: "OpenCode Go",
  baseUrl: "https://opencode.ai",
  auth: {
    apiKey: { name: "OpenCode Go API key" },
    oauth: { name: "opencode-go", loginLabel: "OpenCode Go subscription", isSubscription: true },
  },
  getModels: () => [{ id: "grok-code" }],
};

function runtime() {
  return {
    modelRuntime: {
      getProviders: () => [PROVIDER],
      getProviderAuthStatus: () => ({ configured: true, source: "stored" }),
      getModels: () => [{ id: "grok-code" }],
    },
  };
}

function row(provider: string, userId: string | null) {
  return {
    id: `key-${provider}-${userId ?? "global"}`,
    provider,
    label: "",
    baseUrl: null,
    contextWindow: null,
    maxOutputTokens: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };
}

const USER_ID = "user-1";

describe("listConfiguredProviders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBuildRuntime.mockResolvedValue(runtime());
  });

  it("marks a provider the admin configured as the admin's account", async () => {
    mockFindMany.mockImplementation(({ where }: { where: { userId: string | null } }) =>
      Promise.resolve(where.userId === null ? [row("opencode-go", null)] : []),
    );

    const { availableProviders } = await listConfiguredProviders({ userId: USER_ID });

    expect(availableProviders).toEqual([
      expect.objectContaining({ id: "opencode-go", configured: true, isGlobal: true }),
    ]);
  });

  it("hands the provider to the user once they have a credential of their own", async () => {
    mockFindMany.mockImplementation(({ where }: { where: { userId: string | null } }) =>
      Promise.resolve([
        where.userId === null ? row("opencode-go", null) : row("opencode-go", USER_ID),
      ]),
    );

    const { availableProviders } = await listConfiguredProviders({ userId: USER_ID });

    expect(availableProviders).toEqual([
      expect.objectContaining({ id: "opencode-go", configured: true, isGlobal: false }),
    ]);
  });

  it("has nothing global to hand down in the admin's own scope", async () => {
    mockFindMany.mockResolvedValue([row("opencode-go", null)]);

    const { providers } = await listConfiguredProviders({ userId: null });

    expect(mockBuildRuntime).toHaveBeenCalledWith();
    expect(providers).toEqual([
      expect.objectContaining({ provider: "opencode-go", displayName: "OpenCode Go" }),
    ]);
  });
});
