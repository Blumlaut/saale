import { describe, expect, it } from "vitest";
import {
  isSubagentRoleId,
  READ_ONLY_CHECKOUT_TOOL_CONFIG,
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

  it("gives a triage scout the checkout's read tools and nothing else", () => {
    const scout = resolveSubagentRole("scout")!;
    const config = resolveSubagentToolConfig(scout, READ_ONLY_CHECKOUT_TOOL_CONFIG);

    expect(config.terminal).toBe(true);
    expect(config.web).toBe(false);
    expect(config.subagent).toBe(false);
    expect(config.memory).toBe(false);
    expect(resolveSubagentToolPolicies(scout, null)).toEqual({ write: "off", edit: "off" });
  });

  it("starts a worker on the coder tool set, with the file tools open", () => {
    const worker = resolveSubagentRole("worker")!;
    const config = resolveSubagentToolConfig(worker, null);

    expect(config.terminal).toBe(true);
    expect(config.memory).toBe(true);
    expect(worker.readOnlyShell).toBe(false);
    // A child gets its role's policies, never its parent's coder defaults, so
    // the worker names its own.
    expect(resolveSubagentToolPolicies(worker, null)).toEqual({
      write: "allow",
      edit: "allow",
    });
  });

  it("never opens a chain, whatever the chat's own config says", () => {
    for (const id of SUBAGENT_ROLE_IDS) {
      const config = resolveSubagentToolConfig(resolveSubagentRole(id)!, { subagent: true });
      expect(config.subagent).toBe(false);
    }
  });

  it("keeps a scout's file tools shut, whatever the chat asks for", () => {
    const scout = resolveSubagentRole("scout")!;

    // A stored "allow" cannot hand a reader the file writers: that is the
    // promise the role makes, and a chat launched as a worker is the way to
    // get one.
    expect(resolveSubagentToolPolicies(scout, { write: "allow", edit: "allow" })).toEqual({
      write: "off",
      edit: "off",
    });
  });

  it("lets a chat's own switches widen what a scout may do", () => {
    const scout = resolveSubagentRole("scout")!;

    const config = resolveSubagentToolConfig(scout, { tasks: true });
    expect(config.tasks).toBe(true);
    expect(resolveSubagentToolConfig(scout, { web: false }).web).toBe(false);
  });

  it("narrows a worker without reopening it", () => {
    const worker = resolveSubagentRole("worker")!;

    expect(resolveSubagentToolPolicies(worker, { write: "ask" })).toEqual({
      write: "ask",
      edit: "allow",
    });
  });
});
