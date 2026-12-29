import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { Prisma, type AppSettings } from "@prisma/client";
import {
  ADMIN_PROPERTIES,
  ALL_PROPERTIES,
  coveredColumns,
  findProperty,
  USER_PROPERTIES,
  type UserProperty,
} from "@/lib/settings/properties";
import { ALL_TOOL_INFOS } from "@/lib/pi/tool-infos";
import { TOOL_CATEGORIES } from "@/lib/pi/tool-categories";
import { getAllPurposes } from "@/lib/pi/purposes";
import {
  adminSettingsRow as adminRow,
  userSettingsRow as userRow,
} from "../../helpers/settings-rows";
import {
  isSidebarNavPinned,
  normalizeSidebarNav,
  SIDEBAR_NAV_ITEMS,
} from "@/lib/navigation/sidebar-nav";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Scalar column names of a Prisma model, read from the schema file. */
function scalarColumns(model: string): string[] {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const block = new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`).exec(schema);
  const body = block?.[1];
  if (!body) throw new Error(`Model ${model} not found in prisma/schema.prisma`);

  const names: string[] = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("@@")) continue;
    const match = /^(\w+)\s+(\w+[?[\]]?)/.exec(line);
    const name = match?.[1];
    const type = match?.[2];
    if (!name || !type) continue;
    if (/^(String|Int|Float|Boolean|DateTime|Json|BigInt|Decimal|Bytes)/.test(type)) {
      names.push(name);
    }
  }
  return names;
}

/** A bare AppSettings row with Prisma's defaults, for projection tests. */

/** Apply a property write to a row, the way the writers do. */
function apply(property: UserProperty, row: AppSettings, value: unknown): AppSettings {
  return { ...row, ...property.write(row, value) } as AppSettings;
}

/** A user-scope property by key (throws for unknown or admin keys). */
function userProperty(key: string): UserProperty {
  const property = findProperty(key);
  if (!property) throw new Error(`No property "${key}"`);
  if (property.scope !== "user") throw new Error(`"${key}" is not a user property`);
  return property;
}

// ─── Coverage (the "can't skip the registry" guard) ──────────────────────────

describe("settings registry coverage", () => {
  const INTERNAL: Record<string, string[]> = {
    AppSettings: ["id", "userId", "updatedAt", "features"],
    AdminSettings: ["id", "updatedAt"],
  };

  it("covers every AppSettings column, or declares it internal", () => {
    const covered = new Set(coveredColumns("user"));
    const missing = scalarColumns("AppSettings").filter(
      (column) => !covered.has(column) && !INTERNAL.AppSettings!.includes(column),
    );

    expect(
      missing,
      `Add these to src/lib/settings/properties.ts (or to INTERNAL): ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("covers every AdminSettings column, or declares it internal", () => {
    const covered = new Set(coveredColumns("admin"));
    const missing = scalarColumns("AdminSettings").filter(
      (column) => !covered.has(column) && !INTERNAL.AdminSettings!.includes(column),
    );

    expect(
      missing,
      `Add these to src/lib/settings/properties.ts (or to INTERNAL): ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("does not claim columns that do not exist", () => {
    const real = new Set([...scalarColumns("AppSettings"), ...scalarColumns("AdminSettings")]);
    const phantom = [...coveredColumns("user"), ...coveredColumns("admin")].filter(
      (column) => !real.has(column),
    );
    expect(phantom).toEqual([]);
  });
});

// ─── Derived coverage ────────────────────────────────────────────────────────

describe("settings registry derivation", () => {
  it("exposes enabled and exposure for every tool category", () => {
    for (const category of TOOL_CATEGORIES) {
      expect(findProperty(`tools.category.${category.key}.enabled`), category.key).toBeDefined();
      expect(findProperty(`tools.category.${category.key}.exposure`), category.key).toBeDefined();
    }
  });

  it("exposes a policy for every tool", () => {
    for (const tool of ALL_TOOL_INFOS) {
      expect(findProperty(`tools.policy.${tool.name}`), tool.name).toBeDefined();
    }
  });

  it("exposes a model for every purpose", () => {
    for (const purpose of getAllPurposes()) {
      expect(findProperty(`models.purpose.${purpose.id}`), purpose.id).toBeDefined();
    }
  });

  it("exposes visibility for every hideable sidebar item", () => {
    for (const item of SIDEBAR_NAV_ITEMS) {
      const property = findProperty(`sidebar.${item.id}.hidden`);
      if (isSidebarNavPinned(item.id)) {
        expect(property, `${item.id} is pinned and must not be settable`).toBeUndefined();
      } else {
        expect(property, item.id).toBeDefined();
      }
    }
  });

  it("has unique keys and non-empty metadata", () => {
    const keys = ALL_PROPERTIES.map((property) => property.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const property of ALL_PROPERTIES) {
      expect(property.label, property.key).not.toBe("");
      expect(property.description, property.key).not.toBe("");
      expect(property.columns.length, property.key).toBeGreaterThan(0);
    }
  });
});

// ─── Validation ──────────────────────────────────────────────────────────────

describe("settings validation", () => {
  const accepts = (key: string, value: unknown) => {
    const property = findProperty(key)!;
    return property.schema.safeParse(value).success;
  };

  it("accepts the enumerations it advertises", () => {
    for (const theme of ["light", "dark", "system"]) expect(accepts("theme", theme)).toBe(true);
    for (const level of ["default", "off", "low", "xhigh", "max"])
      expect(accepts("models.thinkingLevel", level)).toBe(true);
    for (const exposure of ["direct", "codemode", "deferred"])
      expect(accepts("tools.category.email.exposure", exposure)).toBe(true);
    for (const policy of ["allow", "auto", "ask", "off"])
      expect(accepts("tools.policy.bash", policy)).toBe(true);
  });

  it("rejects unknown enumerations", () => {
    expect(accepts("theme", "neon")).toBe(false);
    expect(accepts("models.thinkingLevel", "ultra")).toBe(false);
    expect(accepts("tools.category.email.exposure", "banana")).toBe(false);
    expect(accepts("tools.policy.bash", "maybe")).toBe(false);
  });

  it("validates the default feature switches by name", () => {
    expect(accepts("admin.featureDefaults", { mail: true })).toBe(true);
    expect(accepts("admin.featureDefaults", {})).toBe(true);
    expect(accepts("admin.featureDefaults", { mail: "on" })).toBe(false);
    expect(accepts("admin.featureDefaults", { not_a_feature: true })).toBe(false);
  });

  it("validates the plugin directory and switches", () => {
    expect(accepts("admin.piPluginsDir", "/srv/pi-plugins")).toBe(true);
    expect(accepts("admin.piPluginsDir", "")).toBe(true);
    expect(accepts("admin.piPluginsDir", 5)).toBe(false);
    expect(accepts("admin.piPluginsEnabled", true)).toBe(true);
    expect(accepts("admin.piPluginsEnabled", "yes")).toBe(false);
    expect(accepts("admin.piPluginStates", { alpha: { enabled: false } })).toBe(true);
    expect(accepts("admin.piPluginStates", { alpha: { policy: "allow" } })).toBe(true);
    expect(accepts("admin.piPluginStates", {})).toBe(true);
    expect(accepts("admin.piPluginStates", { alpha: { enabled: "no" } })).toBe(false);
    expect(accepts("admin.piPluginStates", { alpha: { policy: "auto" } })).toBe(false);
    expect(accepts("admin.piPluginStates", { alpha: {} })).toBe(false);
    expect(accepts("admin.piPluginStates", { alpha: { enabled: false, extra: 1 } })).toBe(false);
  });

  it("validates the branding colours and the avatar name", () => {
    expect(accepts("admin.themeColors", {})).toBe(true);
    expect(accepts("admin.themeColors", { light: {}, dark: {} })).toBe(true);
    expect(accepts("admin.themeColors", { light: { primary: "#f97316", secondary: "#fff" } })).toBe(
      true,
    );
    expect(accepts("admin.themeColors", { light: { primary: "orange" } })).toBe(false);
    expect(accepts("admin.themeColors", { light: { background: "#ffffff" } })).toBe(false);
    expect(accepts("admin.themeColors", { sepia: { primary: "#ffffff" } })).toBe(false);
    expect(accepts("admin.brandingAvatar", "")).toBe(true);
    expect(accepts("admin.brandingAvatar", "avatar-2f1c0e4a1b2c.png")).toBe(true);
    expect(accepts("admin.brandingAvatar", "../../etc/passwd")).toBe(false);
  });

  it("validates the commit attribution switch and line", () => {
    expect(accepts("admin.commitAttributionEnabled", true)).toBe(true);
    expect(accepts("admin.commitAttributionEnabled", "on")).toBe(false);
    expect(accepts("admin.commitAttributionText", "Co-Authored-By: Saale ($SAALE_MODEL)")).toBe(
      true,
    );
    expect(accepts("admin.commitAttributionText", "")).toBe(true);
    expect(accepts("admin.commitAttributionText", "two\nlines")).toBe(false);
    expect(accepts("admin.commitAttributionText", "x".repeat(201))).toBe(false);
  });

  it("requires provider:model for model references", () => {
    expect(accepts("models.default", "anthropic:claude-sonnet-4")).toBe(true);
    expect(accepts("models.default", "openrouter:anthropic/claude-sonnet-4")).toBe(true);
    expect(accepts("models.default", "claude-sonnet-4")).toBe(false);
    expect(accepts("models.default", "anthropic:")).toBe(false);
    expect(accepts("models.disabled", ["anthropic:claude-sonnet-4"])).toBe(true);
    expect(accepts("models.disabled", ["claude-sonnet-4"])).toBe(false);
  });

  it("offers exactly one GitHub source, of the ones an instance allows", () => {
    for (const source of ["", "app", "cli"]) expect(accepts("github.source", source)).toBe(true);
    expect(accepts("github.source", "both")).toBe(false);
    expect(accepts("github.source", "gh")).toBe(false);

    for (const method of ["choice", "app", "cli"])
      expect(accepts("admin.githubMethod", method)).toBe(true);
    expect(accepts("admin.githubMethod", "both")).toBe(false);

    // Which credential wins when an account also keeps its own GH_TOKEN.
    for (const precedence of ["app", "variable"])
      expect(accepts("admin.githubTokenPrecedence", precedence)).toBe(true);
    expect(accepts("admin.githubTokenPrecedence", "both")).toBe(false);
  });
});

// ─── Projections ─────────────────────────────────────────────────────────────

describe("settings projections", () => {
  it("round-trips a scalar", () => {
    const property = userProperty("theme");
    expect(property.read(apply(property, userRow(), "dark"))).toBe("dark");
    // null restores the default.
    expect(property.read(apply(property, userRow({ theme: "dark" }), null))).toBe("system");
  });

  it("stores compact activity and restores it to the default when cleared", () => {
    const property = userProperty("appearance.compactActivity");
    // Compact is the default every user starts on, existing rows included.
    expect(property.read(userRow())).toBe(true);
    expect(property.read(apply(property, userRow(), false))).toBe(false);
    expect(property.read(apply(property, userRow({ compactActivity: false }), null))).toBe(true);
  });

  it("resets the GitHub token precedence to the app when cleared", () => {
    const property = findProperty("admin.githubTokenPrecedence");
    expect(property?.scope).toBe("admin");
    if (!property || property.scope !== "admin") return;

    expect(property.read(adminRow())).toBe("app");
    const written = property.write(adminRow(), "variable");
    expect(written).toEqual({ githubTokenPrecedence: "variable" });
    // Null restores the default: the app's token, so one credential is used.
    expect(property.write(adminRow(), null)).toEqual({ githubTokenPrecedence: "app" });
  });

  it("round-trips the active GitHub source and can unlink it", () => {
    const property = userProperty("github.source");
    // A row that predates the column is not linked to anything.
    expect(property.read(userRow())).toBe("");
    expect(property.read(apply(property, userRow(), "app"))).toBe("app");
    // One source at a time: setting it again replaces the previous one.
    expect(property.read(apply(property, userRow({ githubSource: "app" }), "cli"))).toBe("cli");
    expect(property.read(apply(property, userRow({ githubSource: "cli" }), null))).toBe("");
  });

  it("round-trips a model reference pair", () => {
    const property = userProperty("models.default");
    const row = apply(property, userRow(), "openai:gpt-5");
    expect(row.defaultModelProvider).toBe("openai");
    expect(row.defaultModelName).toBe("gpt-5");
    expect(property.read(row)).toBe("openai:gpt-5");

    const cleared = apply(property, row, null);
    expect(cleared.defaultModelProvider).toBe("");
    expect(cleared.defaultModelName).toBe("");
    expect(property.read(cleared)).toBeNull();
  });

  it("keeps the tool config sparse and falls back to category defaults", () => {
    const property = userProperty("tools.category.email.enabled");
    const current = userRow();
    expect(property.read(current)).toBe(true); // default

    const off = apply(property, current, false);
    expect(off.defaultToolConfig).toEqual({ email: false });
    expect(property.read(off)).toBe(false);

    // Writing the default again drops the entry rather than storing it.
    const back = apply(property, off, true);
    expect(back.defaultToolConfig).toBe(Prisma.DbNull);
  });

  it("stores default feature switches sparsely and clears the column", () => {
    const property = findProperty("admin.featureDefaults")!;
    if (property.scope !== "admin") throw new Error("expected an admin property");
    const row = adminRow({
      featureDefaults: { jobs: false, nope: true, mail: "yes" } as never,
    });

    // Unknown names and non-booleans never survive a read or a write.
    expect(property.read(row)).toEqual({ jobs: false });
    expect(property.write(row, { mail: false, nope: true })).toEqual({
      featureDefaults: { mail: false },
    });
    expect(property.write(row, {})).toEqual({ featureDefaults: Prisma.DbNull });
  });

  it("stores plugin switches and approval defaults sparsely", () => {
    const property = findProperty("admin.piPluginStates")!;
    if (property.scope !== "admin") throw new Error("expected an admin property");
    const row = adminRow({
      piPluginStates: { off: { enabled: false }, on: { enabled: true }, junk: "x" } as never,
    });

    // An enabled plugin is the default, so it is stored as its absence.
    expect(property.read(row)).toEqual({ off: { enabled: false } });
    expect(
      property.write(row, {
        on: { enabled: true },
        off: { enabled: false },
        allowed: { policy: "allow" },
        onWithPolicy: { enabled: true, policy: "ask" },
      }),
    ).toEqual({
      piPluginStates: {
        off: { enabled: false },
        allowed: { policy: "allow" },
        onWithPolicy: { policy: "ask" },
      },
    });
    expect(property.write(row, {})).toEqual({ piPluginStates: Prisma.DbNull });
  });

  it("merges tool exposure without disturbing other categories", () => {
    const email = userProperty("tools.category.email.exposure");
    const infra = userProperty("tools.category.infra.exposure");

    const row = apply(infra, apply(email, userRow(), "direct"), "deferred");
    expect(row.toolExposure).toEqual({ email: "direct", infra: "deferred" });
    expect(email.read(row)).toBe("direct");
    expect(infra.read(row)).toBe("deferred");

    // Each category's default is stored as absence.
    const reset = apply(email, row, "codemode");
    expect(reset.toolExposure).toEqual({ infra: "deferred" });
  });

  it("merges tool policies, dropping catalog defaults and keeping plugin tools", () => {
    const bash = userProperty("tools.policy.bash");
    const web = userProperty("tools.policy.web_search");

    // A name no catalog entry carries is a plugin's tool. Its approval default
    // lives in the admin's plugin settings, so the stored policy is kept.
    const row = apply(bash, userRow({ toolPolicies: { vcc_recall: "allow" } }), "off");
    expect(row.toolPolicies).toEqual({ bash: "off", vcc_recall: "allow" });

    const both = apply(web, row, "ask");
    expect(both.toolPolicies).toEqual({ bash: "off", vcc_recall: "allow", web_search: "ask" });
    // web_search's default is allow, so "ask" is stored.
    expect(web.read(both)).toBe("ask");
  });

  it("keeps a policy stored for an MCP tool", () => {
    const bash = userProperty("tools.policy.bash");
    // A server set to allow, with one tool of it held back to ask: the tool's
    // own policy is the only record of that, so it survives a column write.
    const row = apply(
      bash,
      userRow({
        toolPolicies: { mcp__homeassistant__HassTurnOn: "ask", vcc_recall: "allow" },
      }),
      "off",
    );

    expect(row.toolPolicies).toEqual({
      bash: "off",
      mcp__homeassistant__HassTurnOn: "ask",
      vcc_recall: "allow",
    });
  });

  it("round-trips a purpose model override and clears it", () => {
    const property = userProperty("models.purpose.email_draft");
    const row = apply(property, userRow(), "anthropic:claude-sonnet-4");
    expect(row.purposeModelOverrides).toEqual({
      email_draft: { provider: "anthropic", model: "claude-sonnet-4" },
    });
    expect(property.read(row)).toBe("anthropic:claude-sonnet-4");

    const cleared = apply(property, row, null);
    expect(cleared.purposeModelOverrides).toBe(Prisma.DbNull);
    expect(property.read(cleared)).toBeNull();
  });

  it("hides a sidebar item and restores an all-default layout to null", () => {
    const property = userProperty("sidebar.mail.hidden");
    const row = apply(property, userRow(), true);

    const entries = normalizeSidebarNav(row.sidebarItems);
    expect(entries.find((entry) => entry.id === "mail")?.hidden).toBe(true);
    expect(property.read(row)).toBe(true);

    const restored = apply(property, row, false);
    expect(restored.sidebarItems).toBe(Prisma.DbNull);
    expect(property.read(restored)).toBe(false);
  });

  it("stores branding colours sparsely and clears the column", () => {
    const property = findProperty("admin.themeColors")!;
    if (property.scope !== "admin") throw new Error("expected an admin property");
    const row = adminRow({
      themeColors: {
        light: { primary: "#ABC", background: "#ffffff" },
        dark: { secondary: "nope" },
      },
    });

    // Only brandable tokens survive, normalized to one case.
    expect(property.read(row)).toEqual({ light: { primary: "#aabbcc" }, dark: {} });
    expect(property.write(row, { dark: { primary: "#60A5FA" } })).toEqual({
      themeColors: { light: {}, dark: { primary: "#60a5fa" } },
    });
    expect(property.write(row, { light: {} })).toEqual({ themeColors: Prisma.DbNull });
  });

  it("stores the agent avatar file name, and clears it back to the mark", () => {
    const property = findProperty("admin.brandingAvatar")!;
    if (property.scope !== "admin") throw new Error("expected an admin property");
    const name = "avatar-2f1c0e4a1b2c.png";
    const row = adminRow();

    expect(property.read(adminRow({ brandingAvatar: name }))).toBe(name);
    expect(property.write(row, ` ${name} `)).toEqual({ brandingAvatar: name });
    expect(property.write(row, null)).toEqual({ brandingAvatar: "" });
  });

  it("exposes admin properties only in the admin scope", () => {
    for (const property of ADMIN_PROPERTIES) {
      expect(property.scope).toBe("admin");
      expect(findProperty(property.key)?.scope).toBe("admin");
    }
    for (const property of USER_PROPERTIES) {
      expect(property.scope).toBe("user");
    }
  });
});
