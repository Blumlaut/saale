import { describe, expect, it } from "vitest";
import { CODER_TOOL_DEFAULTS, resolveCoderToolPolicies } from "@/lib/pi/coder-tools";
import { TOOL_CATEGORIES } from "@/lib/pi/tool-categories";
import { findProperty } from "@/lib/settings/properties";

describe("coder tool config", () => {
  it("turns on the worktree tools and leaves the app's own off", () => {
    expect(CODER_TOOL_DEFAULTS.terminal).toBe(true);
    expect(CODER_TOOL_DEFAULTS.web).toBe(true);
    expect(CODER_TOOL_DEFAULTS.memory).toBe(true);
    // A connected MCP server keeps working in a coder chat.
    expect(CODER_TOOL_DEFAULTS.mcp).toBe(true);
    expect(CODER_TOOL_DEFAULTS.email).toBe(false);
    expect(CODER_TOOL_DEFAULTS.calendar).toBe(false);
    expect(CODER_TOOL_DEFAULTS.jobs).toBe(false);
  });
});

describe("coder tool policies", () => {
  it("leaves the file tools open", () => {
    const policies = resolveCoderToolPolicies(null);
    expect(policies.write).toBe("allow");
    expect(policies.edit).toBe("allow");
  });

  it("keeps a policy the user set", () => {
    const policies = resolveCoderToolPolicies({ write: "off", mail_send: "ask" });
    expect(policies.write).toBe("off");
    expect(policies.edit).toBe("allow");
    expect(policies.mail_send).toBe("ask");
  });
});

describe("coder settings properties", () => {
  it("exposes a toggle per tool category", () => {
    for (const category of TOOL_CATEGORIES) {
      const property = findProperty(`coder.tools.category.${category.key}.enabled`);
      expect(property, category.key).toBeDefined();
      expect(property?.scope).toBe("user");
      expect(property?.columns).toEqual(["coderToolConfig"]);
    }
  });
});
