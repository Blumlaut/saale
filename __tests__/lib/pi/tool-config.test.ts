import { describe, expect, it } from "vitest";
import { CODER_TOOL_DEFAULTS } from "@/lib/pi/coder-tools";
import {
  DEFAULT_TOOL_CONFIG,
  layerToolConfig,
  resolveChatToolConfig,
  resolveProjectChatToolConfig,
  resolveProjectToolConfig,
  sparseToolConfig,
} from "@/lib/pi/tool-config";
import { TOOL_CATEGORIES } from "@/lib/pi/tool-categories";

describe("tool config layers", () => {
  it("keeps only known categories with boolean values", () => {
    expect(sparseToolConfig({ infra: true, gone: true, email: "yes", web: false })).toEqual({
      infra: true,
      web: false,
    });
    expect(sparseToolConfig(null)).toEqual({});
  });

  it("lays sparse layers in order over defaults", () => {
    const config = layerToolConfig(DEFAULT_TOOL_CONFIG, [
      { infra: true, web: false },
      { infra: false, web: true, memory: false },
    ]);
    expect(config.infra).toBe(true);
    expect(config.web).toBe(false);
    expect(config.memory).toBe(false);
    expect(config.terminal).toBe(DEFAULT_TOOL_CONFIG.terminal);
  });

  it("lets a plain chat's own switch beat the account's chat default", () => {
    const config = resolveChatToolConfig({ infra: true }, { infra: false, email: true });
    expect(config.infra).toBe(true);
    expect(config.email).toBe(true);
    expect(config.terminal).toBe(DEFAULT_TOOL_CONFIG.terminal);
  });

  it("lets a project's switch beat the account's project default", () => {
    const config = resolveProjectChatToolConfig(
      { infra: false },
      { infra: true, email: true },
      { email: false, calendar: true },
    );
    // A chat's own choice wins over its project.
    expect(config.infra).toBe(false);
    // The project's choice wins over the account default.
    expect(config.email).toBe(true);
    // The account default fills a category neither names.
    expect(config.calendar).toBe(true);
    // Everything else falls to the coder defaults.
    expect(config.terminal).toBe(CODER_TOOL_DEFAULTS.terminal);
  });

  it("resolves project settings over the account defaults", () => {
    const config = resolveProjectToolConfig({ infra: true }, { web: false, email: true });
    expect(config.infra).toBe(true);
    expect(config.email).toBe(true);
    expect(config.web).toBe(false);
    expect(config.jobs).toBe(CODER_TOOL_DEFAULTS.jobs);
  });

  it("names every category in the resolved config", () => {
    expect(Object.keys(resolveChatToolConfig(null)).sort()).toEqual(
      TOOL_CATEGORIES.map((category) => category.key).sort(),
    );
  });
});
