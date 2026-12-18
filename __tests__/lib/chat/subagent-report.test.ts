import { describe, expect, it } from "vitest";
import { buildSubagentReport } from "@/lib/chat/subagent-report";
import { MAX_SUBAGENT_REPORT_CHARS } from "@/lib/chat/subagent-report-limit";

/** The message a background child leaves behind: it names the agent, its work
 * and where the rest of it is. */
describe("the report a background subagent leaves", () => {
  it("names the child, says what it found and links its chat", () => {
    const report = buildSubagentReport({
      roleLabel: "Scout",
      name: "Brisk Otter",
      title: "Check the lock order",
      body: "The lock is taken in startRun, then again in saveTurn.",
      href: "/dashboard/coder/project-1/child-1",
    });

    expect(report).toContain('The scout subagent "Brisk Otter" is done.');
    expect(report).toContain("It was working on: Check the lock order");
    expect(report).toContain("The lock is taken in startRun, then again in saveTurn.");
    expect(report).toContain("/dashboard/coder/project-1/child-1");
  });

  it("says so when the child said nothing", () => {
    const report = buildSubagentReport({
      roleLabel: "Worker",
      name: "Quiet Heron",
      title: "Run the tests",
      body: "   ",
      href: "/dashboard/chat/child-2",
    });

    expect(report).toContain("(it reported nothing)");
  });

  it("keeps a long report whole up to the carrier's bound", () => {
    const body = "x".repeat(5_000);

    const report = buildSubagentReport({
      roleLabel: "Scout",
      name: "Amber Fox",
      title: "Read everything",
      body,
      href: "/dashboard/chat/child-3",
    });

    expect(report).toContain(body);
  });

  it("caps a report past the carrier's bound", () => {
    const report = buildSubagentReport({
      roleLabel: "Scout",
      name: "Amber Fox",
      title: "Read everything",
      body: "x".repeat(MAX_SUBAGENT_REPORT_CHARS + 1_000),
      href: "/dashboard/chat/child-3",
    });

    expect(report.length).toBeLessThan(MAX_SUBAGENT_REPORT_CHARS + 300);
    expect(report).toContain("…");
  });
});
