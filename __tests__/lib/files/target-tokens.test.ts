import { describe, expect, it } from "vitest";
import {
  MACHINE_FILE_TARGET_PREFIX,
  PROJECT_FILE_TARGET_PREFIX,
  USER_FILE_TARGET,
  machineFileTarget,
  parseFileTargetToken,
  projectFileTarget,
} from "@/lib/files/target-tokens";

describe("file target tokens", () => {
  it("names one machine's files", () => {
    expect(machineFileTarget("abc123")).toBe(`${MACHINE_FILE_TARGET_PREFIX}abc123`);
  });

  it("names a shared project's files", () => {
    expect(projectFileTarget("proj1")).toBe(`${PROJECT_FILE_TARGET_PREFIX}proj1`);
  });

  it("reads the user's own workspace from nothing at all", () => {
    expect(parseFileTargetToken(null)).toEqual({ kind: "workspace" });
    expect(parseFileTargetToken("")).toEqual({ kind: "workspace" });
    expect(parseFileTargetToken(USER_FILE_TARGET)).toEqual({ kind: "workspace" });
  });

  it("reads a machine id out of its token", () => {
    expect(parseFileTargetToken(machineFileTarget("abc123"))).toEqual({
      kind: "machine",
      machineId: "abc123",
    });
  });

  it("reads a project id out of its token", () => {
    expect(parseFileTargetToken(projectFileTarget("proj1"))).toEqual({
      kind: "project",
      projectId: "proj1",
    });
  });

  it("refuses a token that names no machine", () => {
    expect(parseFileTargetToken(MACHINE_FILE_TARGET_PREFIX)).toBeNull();
  });

  it("refuses a token that names no project", () => {
    expect(parseFileTargetToken(PROJECT_FILE_TARGET_PREFIX)).toBeNull();
  });

  it("refuses a target it does not know", () => {
    expect(parseFileTargetToken("elsewhere:/tmp")).toBeNull();
    expect(parseFileTargetToken("machine")).toBeNull();
    expect(parseFileTargetToken("project")).toBeNull();
    expect(parseFileTargetToken("/workspace")).toBeNull();
  });
});
