import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

import {
  adminSettingsRow as adminRow,
  userSettingsRow as userRow,
} from "../../helpers/settings-rows";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  upsertUserSettings: vi.fn(),
  updateUserSettings: vi.fn(),
  upsertAdminSettings: vi.fn(),
  updateAdminSettings: vi.fn(),
  findAdminSettings: vi.fn(),
  evictUserSessions: vi.fn(),
  evictAllSessions: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    appSettings: {
      upsert: mocks.upsertUserSettings,
      update: mocks.updateUserSettings,
    },
    adminSettings: {
      upsert: mocks.upsertAdminSettings,
      update: mocks.updateAdminSettings,
      findUnique: mocks.findAdminSettings,
    },
  },
}));

vi.mock("@/lib/pi/agent-pool", () => ({
  evictUserSessions: mocks.evictUserSessions,
  evictAllSessions: mocks.evictAllSessions,
}));

const redisKeys = new Map<string, string>();
vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    set: async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && redisKeys.has(key)) return null;
      redisKeys.set(key, value);
      return "OK";
    },
    del: async (key: string) => (redisKeys.delete(key) ? 1 : 0),
    eval: async (_script: string, _keys: number, key: string, token: string) => {
      if (redisKeys.get(key) !== token) return 0;
      redisKeys.delete(key);
      return 1;
    },
  }),
}));

import {
  applyAdminSettingsPatch,
  applyUserSettingsPatch,
  isAdminUser,
  listSettings,
  setSetting,
  SettingsError,
} from "@/lib/settings/update";

const USER_ID = "user-1";

/** Arguments of the last call to a mock. */
function lastArgs(mock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const args = mock.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
  if (!args) throw new Error("mock was not called");
  return args;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUser.mockResolvedValue({ role: "user" });
  mocks.upsertUserSettings.mockResolvedValue(userRow());
  mocks.updateUserSettings.mockImplementation(async ({ data }: { data: object }) => ({
    ...userRow(),
    ...data,
  }));
  mocks.upsertAdminSettings.mockResolvedValue(adminRow());
  mocks.updateAdminSettings.mockImplementation(async ({ data }: { data: object }) => ({
    ...adminRow(),
    ...data,
  }));
  mocks.findAdminSettings.mockResolvedValue({ archivedRetentionDays: 0 });
  mocks.evictUserSessions.mockResolvedValue(1);
  mocks.evictAllSessions.mockResolvedValue(3);
});

describe("isAdminUser", () => {
  it("is true only for the admin role", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });
    expect(await isAdminUser(USER_ID)).toBe(true);

    mocks.findUser.mockResolvedValue({ role: "user" });
    expect(await isAdminUser(USER_ID)).toBe(false);

    mocks.findUser.mockResolvedValue(null);
    expect(await isAdminUser(USER_ID)).toBe(false);
  });
});

describe("listSettings", () => {
  it("omits admin settings for a regular user", async () => {
    const views = await listSettings(USER_ID);

    expect(views.some((view) => view.key === "theme")).toBe(true);
    expect(views.some((view) => view.scope === "admin")).toBe(false);
    // The admin row is never even loaded.
    expect(mocks.upsertAdminSettings).not.toHaveBeenCalled();
  });

  it("includes admin settings for an admin", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    const views = await listSettings(USER_ID);

    const admin = views.find((view) => view.key === "admin.signupsEnabled");
    expect(admin).toBeDefined();
    expect(admin!.value).toBe(true);
  });

  it("filters by group prefix and by exact key", async () => {
    const byKey = await listSettings(USER_ID, { key: "models.default" });
    expect(byKey.map((view) => view.key)).toEqual(["models.default"]);

    const byGroup = await listSettings(USER_ID, { group: "tools.category.email" });
    expect(byGroup.map((view) => view.key).sort()).toEqual([
      "tools.category.email.enabled",
      "tools.category.email.exposure",
    ]);
  });
});

describe("setSetting", () => {
  it("rejects an unknown key", async () => {
    await expect(setSetting(USER_ID, "not.a.setting", 1)).rejects.toThrow(SettingsError);
    expect(mocks.updateUserSettings).not.toHaveBeenCalled();
  });

  it("rejects an invalid value", async () => {
    await expect(setSetting(USER_ID, "theme", "neon")).rejects.toThrow(/Invalid value/);
    expect(mocks.updateUserSettings).not.toHaveBeenCalled();
  });

  it("writes a scalar and reports the stored value", async () => {
    const view = await setSetting(USER_ID, "theme", "dark");

    expect(view.value).toBe("dark");
    expect(lastArgs(mocks.updateUserSettings)).toEqual({
      where: { userId: USER_ID },
      data: { theme: "dark" },
    });
  });

  it("resets to the default with null", async () => {
    await setSetting(USER_ID, "theme", null);

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ theme: "system" });
  });

  it("keeps an account's window inside the instance's", async () => {
    mocks.findAdminSettings.mockResolvedValue({ archivedRetentionDays: 90 });

    await setSetting(USER_ID, "chat.archivedRetentionDays", 400);

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ archivedRetentionDays: 90 });
  });

  it("stores 0 as the account following the instance, not as the ceiling", async () => {
    mocks.findAdminSettings.mockResolvedValue({ archivedRetentionDays: 90 });

    await setSetting(USER_ID, "chat.archivedRetentionDays", 0);

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ archivedRetentionDays: 0 });
  });

  it("evicts pooled sessions for a setting that feeds them", async () => {
    await setSetting(USER_ID, "tools.category.email.enabled", false);

    expect(mocks.evictUserSessions).toHaveBeenCalledWith(USER_ID);
  });

  it("turns one notification category off without touching the others", async () => {
    const view = await setSetting(USER_ID, "notifications.email", false);

    expect(view.value).toBe(false);
    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      pushNotifications: { email: false },
    });
    // A notification switch does not shape an agent session.
    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
  });

  it("does not evict for a setting sessions do not read", async () => {
    await setSetting(USER_ID, "theme", "light");

    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
  });

  it("refuses an admin setting for a regular user", async () => {
    await expect(setSetting(USER_ID, "admin.signupsEnabled", false)).rejects.toThrow(
      /administrator/,
    );
    expect(mocks.updateAdminSettings).not.toHaveBeenCalled();
  });

  it("allows an admin to change an admin setting", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    const view = await setSetting(USER_ID, "admin.signupsEnabled", false);

    expect(view.value).toBe(false);
    expect(lastArgs(mocks.updateAdminSettings)).toEqual({
      where: { id: "global" },
      data: { signupsEnabled: false },
    });
  });

  it("never writes a user setting to the admin table", async () => {
    await setSetting(USER_ID, "models.default", "openai:gpt-5");

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      defaultModelProvider: "openai",
      defaultModelName: "gpt-5",
    });
    expect(mocks.updateAdminSettings).not.toHaveBeenCalled();
  });
});

describe("applyUserSettingsPatch", () => {
  it("ignores columns no property owns", async () => {
    await applyUserSettingsPatch(USER_ID, { notAColumn: "x", theme: "dark" });

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ theme: "dark" });
  });

  it("keeps a 0 as the account following the instance", async () => {
    mocks.findAdminSettings.mockResolvedValue({ archivedRetentionDays: 90 });

    await applyUserSettingsPatch(USER_ID, { archivedRetentionDays: 0 });

    // Following it, not copying it: a window the instance raises later reaches
    // this account too.
    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ archivedRetentionDays: 0 });
  });

  it("leaves a window shorter than the instance's alone", async () => {
    mocks.findAdminSettings.mockResolvedValue({ archivedRetentionDays: 90 });

    await applyUserSettingsPatch(USER_ID, { archivedRetentionDays: 14 });

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({ archivedRetentionDays: 14 });
  });

  it("rejects a value that fails its property's validation", async () => {
    await expect(
      applyUserSettingsPatch(USER_ID, { defaultThinkingLevel: "ultra" }),
    ).rejects.toThrow(SettingsError);
    expect(mocks.updateUserSettings).not.toHaveBeenCalled();
  });

  it("folds properties that share a column instead of clobbering", async () => {
    await applyUserSettingsPatch(USER_ID, {
      defaultToolConfig: { email: false, tasks: false },
    });

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      defaultToolConfig: { email: false, tasks: false },
    });
  });

  it("normalizes a stored blob, keeping plugin tools", async () => {
    await applyUserSettingsPatch(USER_ID, {
      toolPolicies: { bash: "off", read: "allow", vcc_recall: "allow" },
    });

    // `read` ships allowed, so its entry is the default and drops. `vcc_recall`
    // has no catalog entry, so it is a plugin's tool and its policy is kept.
    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      toolPolicies: { bash: "off", vcc_recall: "allow" },
    });
  });

  it("keeps the policy of an MCP tool, which has no catalog entry", async () => {
    await applyUserSettingsPatch(USER_ID, {
      toolPolicies: { mcp__homeassistant__HassTurnOn: "ask" },
    });

    // The gate resolves `mcp__server__tool` from this map, so dropping the name
    // would quietly put the tool back on its server's policy.
    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      toolPolicies: { mcp__homeassistant__HassTurnOn: "ask" },
    });
  });

  it("evicts the user's sessions when an MCP tool's policy changes", async () => {
    await applyUserSettingsPatch(USER_ID, {
      toolPolicies: { mcp__homeassistant__HassTurnOn: "ask" },
    });

    // A session keeps the policies it was built with, and no property covers an
    // MCP tool, so the column itself has to trigger the rebuild.
    expect(mocks.evictUserSessions).toHaveBeenCalledWith(USER_ID);
  });

  it("leaves the sessions alone when a policy patch changes nothing", async () => {
    mocks.upsertUserSettings.mockResolvedValue(
      userRow({ toolPolicies: { mcp__homeassistant__HassTurnOn: "ask" } }),
    );

    await applyUserSettingsPatch(USER_ID, {
      toolPolicies: { mcp__homeassistant__HassTurnOn: "ask" },
    });

    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
  });

  it("rejects an invalid value inside a blob", async () => {
    await expect(
      applyUserSettingsPatch(USER_ID, { toolPolicies: { bash: "bogus" } }),
    ).rejects.toThrow(SettingsError);
    expect(mocks.updateUserSettings).not.toHaveBeenCalled();
  });

  it("evicts when a touched column feeds a session", async () => {
    await applyUserSettingsPatch(USER_ID, { agentCustomInstructions: "be terse" });

    expect(mocks.evictUserSessions).toHaveBeenCalledWith(USER_ID);
  });

  it("does not evict for a change sessions do not read", async () => {
    await applyUserSettingsPatch(USER_ID, { sidebarItems: null });

    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
  });

  it("keeps a notification switch sparse on the column it shares", async () => {
    await applyUserSettingsPatch(USER_ID, {
      pushNotifications: { chatDone: true, coderDone: true, calendar: true, email: false },
    });

    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      pushNotifications: { email: false },
    });
  });

  it("clears a notification entry when it is switched back to its default", async () => {
    await applyUserSettingsPatch(USER_ID, {
      pushNotifications: { chatDone: true, coderDone: true, calendar: true, email: true },
    });

    // Every category is on, which is what an empty column means.
    expect(lastArgs(mocks.updateUserSettings).data).toEqual({
      pushNotifications: Prisma.DbNull,
    });
  });

  it("returns the current row unchanged when no known column is patched", async () => {
    const row = await applyUserSettingsPatch(USER_ID, { nonsense: true });

    expect(row.userId).toBe(USER_ID);
    expect(mocks.updateUserSettings).not.toHaveBeenCalled();
  });
});

describe("applyAdminSettingsPatch", () => {
  it("refuses a non-admin", async () => {
    await expect(applyAdminSettingsPatch(USER_ID, { signupsEnabled: false })).rejects.toThrow(
      SettingsError,
    );
    expect(mocks.updateAdminSettings).not.toHaveBeenCalled();
  });

  it("writes a valid patch for an admin", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await applyAdminSettingsPatch(USER_ID, { signupsEnabled: false, notAColumn: 1 });

    expect(lastArgs(mocks.updateAdminSettings)).toEqual({
      where: { id: "global" },
      data: { signupsEnabled: false },
    });
  });

  it("rebuilds every pooled session for a global plugin setting", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await applyAdminSettingsPatch(USER_ID, { piPluginsEnabled: true });

    expect(lastArgs(mocks.updateAdminSettings).data).toEqual({ piPluginsEnabled: true });
    expect(mocks.evictAllSessions).toHaveBeenCalled();
    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
  });

  it("rebuilds only the acting admin's sessions for a non-global setting", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await applyAdminSettingsPatch(USER_ID, {
      globalProviderModels: { openai: { enabled: false } },
    });

    expect(mocks.evictUserSessions).toHaveBeenCalledWith(USER_ID);
    expect(mocks.evictAllSessions).not.toHaveBeenCalled();
  });

  it("does not rebuild anything when the plugin set did not change", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });
    mocks.upsertAdminSettings.mockResolvedValue(adminRow({ piPluginsEnabled: true }));

    await applyAdminSettingsPatch(USER_ID, { piPluginsEnabled: true });

    expect(mocks.evictAllSessions).not.toHaveBeenCalled();
  });

  it("saves the workspace name trimmed", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await applyAdminSettingsPatch(USER_ID, { workspaceName: "  Acme Console  " });

    expect(lastArgs(mocks.updateAdminSettings).data).toEqual({ workspaceName: "Acme Console" });
    // Renaming touches nothing a running session holds.
    expect(mocks.evictUserSessions).not.toHaveBeenCalled();
    expect(mocks.evictAllSessions).not.toHaveBeenCalled();
  });

  it("rejects a workspace name longer than the wordmark holds", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await expect(
      applyAdminSettingsPatch(USER_ID, { workspaceName: "x".repeat(41) }),
    ).rejects.toThrow(SettingsError);
    expect(mocks.updateAdminSettings).not.toHaveBeenCalled();
  });

  it("rejects an invalid admin value", async () => {
    mocks.findUser.mockResolvedValue({ role: "admin" });

    await expect(
      applyAdminSettingsPatch(USER_ID, { globalProviderModels: "not-an-object" }),
    ).rejects.toThrow(SettingsError);
    expect(mocks.updateAdminSettings).not.toHaveBeenCalled();
  });
});
