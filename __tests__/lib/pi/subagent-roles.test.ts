import { describe, expect, it } from "vitest";
import {
  isSubagentRoleId,
  resolveSubagentRole,
  resolveSubagentToolConfig,
  resolveSubagentToolPolicies,
  SUBAGENT_ROLE_IDS,
} from "@/lib/pi/subagent-roles";

describe("subagent roles", () => {
  it("resolves each declared role and nothing else", () => {
    for (const id of SUBAGENT_ROLE_IDS) {
      expect(resolveSubagentRole(id)?.id).toBe(id);
    }

    expect(resolveSubagentRole("reviewer")).toBeNull();
    expect(resolveSubagentRole(null)).toBeNull();
    expect(isSubagentRoleId("scout")).toBe(true);
    expect(isSubagentRoleId("oracle")).toBe(false);
  });

  it("starts a scout unable to write, and its shell on the read-only rule", () => {
    const scout = resolveSubagentRole("scout")!;
    const config = resolveSubagentToolConfig(scout, null);

    expect(config.write).toBe(undefined);
    expect(config.terminal).toBe(true);
    expect(scout.readOnlyShell).toBe(true);
    expect(resolveSubagentToolPolicies(scout, null)).toEqual({ write: "off", edit: "off" });
  });

  it("starts a worker on the coder tool set", () => {
    const worker = resolveSubagentRole("worker")!;
    const config = resolveSubagentToolConfig(worker, null);

    expect(config.terminal).toBe(true);
    expect(config.memory).toBe(true);
    expect(worker.readOnlyShell).toBe(false);
  });

  it("never opens a chain, whatever the chat's own config says", () => {
    for (const id of SUBAGENT_ROLE_IDS) {
      const config = resolveSubagentToolConfig(resolveSubagentRole(id)!, { subagent: true });
      expect(config.subagent).toBe(false);
    }
  });

  it("lets a chat's own switches widen what a scout may do", () => {
    const scout = resolveSubagentRole("scout")!;

    const config = resolveSubagentToolConfig(scout, { tasks: true });
    expect(config.tasks).toBe(true);

    // The role's restriction is a default, and the user's own choice wins.
    expect(resolveSubagentToolPolicies(scout, { write: "allow" })).toEqual({
      write: "allow",
      edit: "off",
    });
  });
});
