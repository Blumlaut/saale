import { describe, expect, it } from "vitest";
import { defaultFeatures } from "@/lib/permissions/features";
import {
  availableToolCategories,
  gateToolConfig,
  isCategoryAvailable,
} from "@/lib/permissions/tool-gating";

/**
 * A feature an admin switched off has to disappear from the tool registry, the
 * settings screens and the prompt. These three answers are what all of them ask.
 */
describe("tool gating by feature", () => {
  it("keeps every category while the account has every feature", () => {
    const features = defaultFeatures();

    expect(isCategoryAvailable("subagent", features)).toBe(true);
    expect(availableToolCategories(features).map((category) => category.key)).toContain("subagent");
    expect(gateToolConfig({ subagent: true }, features)).toEqual({ subagent: true });
  });

  it("takes a category away with its feature", () => {
    const features = { ...defaultFeatures(), subagents: false };

    expect(isCategoryAvailable("subagent", features)).toBe(false);
    expect(availableToolCategories(features).map((category) => category.key)).not.toContain(
      "subagent",
    );
    expect(gateToolConfig({ subagent: true, terminal: true }, features)).toEqual({
      subagent: false,
      terminal: true,
    });
  });

  it("leaves a category with no owning feature alone", () => {
    const features = { ...defaultFeatures(), coder: false };

    // Settings is the one category no feature owns, so nothing switches it off.
    expect(isCategoryAvailable("settings", features)).toBe(true);
  });
});
