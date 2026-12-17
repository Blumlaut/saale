import { describe, expect, it } from "vitest";
import {
  matchesTriageLabels,
  parseTriageAnswer,
  isPendingStale,
  parseTriageResult,
  triageNeeded,
  triagePrompt,
  triageStateFromRow,
} from "@/lib/coder/issue-triage-rules";

/** How the triage model is asked, read and invalidated. */

const UPDATED = "2026-01-02T00:00:00.000Z";

describe("triagePrompt", () => {
  it("hands the model the issue, its labels and its comments", () => {
    const prompt = triagePrompt({
      number: 4,
      kind: "issue",
      title: "Crash on save",
      body: "It crashes.",
      labels: ["bug"],
      author: "ann",
      url: "https://github.com/acme/saale/issues/4",
      updatedAt: UPDATED,
      comments: [
        { id: "c", author: "bob", avatarUrl: null, body: "Also on Windows.", createdAt: UPDATED },
      ],
    });

    expect(prompt).toContain("Issue #4: Crash on save");
    expect(prompt).toContain("Author: ann · Labels: bug");
    expect(prompt).toContain("It crashes.");
    expect(prompt).toContain("- bob: Also on Windows.");
  });

  it("asks the chat to read the checkout and answer in JSON only", () => {
    const prompt = triagePrompt({
      number: 4,
      kind: "issue",
      title: "Crash on save",
      body: "It crashes.",
      labels: [],
      author: null,
      url: "https://github.com/acme/saale/issues/4",
      updatedAt: UPDATED,
    });

    expect(prompt).toContain("You can only read files.");
    expect(prompt).toContain("Your last message is one JSON object and nothing else:");
  });

  it("cuts a body the model does not need in full", () => {
    const prompt = triagePrompt({
      number: 4,
      kind: "issue",
      title: "Big",
      body: "x".repeat(30_000),
      labels: [],
      author: null,
      url: "https://github.com/acme/saale/issues/4",
      updatedAt: UPDATED,
    });

    expect(prompt.length).toBeLessThanOrEqual(14_000);
  });
});

describe("parseTriageResult", () => {
  it("reads the model's answer", () => {
    expect(
      parseTriageResult({
        summary: " It crashes on save. ",
        category: "bug",
        severity: "high",
        files: ["src/a.ts", "", 4],
        approach: "Guard the null session.",
      }),
    ).toEqual({
      summary: "It crashes on save.",
      category: "bug",
      severity: "high",
      files: ["src/a.ts"],
      approach: "Guard the null session.",
    });
  });

  it("falls back on values outside the lists", () => {
    const parsed = parseTriageResult({
      summary: "Add dark mode",
      category: "feature",
      severity: "catastrophic",
      files: "src/a.ts",
      approach: "Add a theme toggle.",
    });
    expect(parsed?.severity).toBe("medium");
    expect(parsed?.files).toEqual([]);

    expect(parseTriageResult({ summary: "x", approach: "y", category: "spicy" })?.category).toBe(
      "other",
    );
  });

  it("refuses an answer that is not a triage", () => {
    expect(parseTriageResult({ summary: "No plan" })).toBeNull();
    expect(parseTriageResult({ approach: "No summary" })).toBeNull();
    expect(parseTriageResult("prose")).toBeNull();
    expect(parseTriageResult([])).toBeNull();
  });
});

describe("parseTriageAnswer", () => {
  const answer = {
    summary: "It crashes on save.",
    category: "bug",
    severity: "high",
    files: ["src/a.ts"],
    approach: "Guard the null session.",
  };

  it("reads plain JSON, a fenced block and JSON after prose", () => {
    expect(parseTriageAnswer(JSON.stringify(answer))?.summary).toBe("It crashes on save.");
    expect(parseTriageAnswer("```json\n" + JSON.stringify(answer) + "\n```")?.summary).toBe(
      "It crashes on save.",
    );
    expect(parseTriageAnswer(`I read src/a.ts.\n${JSON.stringify(answer)}`)?.approach).toBe(
      "Guard the null session.",
    );
  });

  it("returns null for a message with no triage in it", () => {
    expect(parseTriageAnswer("It is a bug.")).toBeNull();
    expect(parseTriageAnswer('{"summary":"No plan"}')).toBeNull();
  });
});

describe("matchesTriageLabels", () => {
  it("reads every issue while the filter is empty", () => {
    expect(matchesTriageLabels([], [])).toBe(true);
    expect(matchesTriageLabels(["bug"], [])).toBe(true);
  });

  it("lets an issue through when any label matches, whatever the case", () => {
    expect(matchesTriageLabels(["Bug", "docs"], ["bug", "triage"])).toBe(true);
    expect(matchesTriageLabels(["docs"], ["bug"])).toBe(false);
    expect(matchesTriageLabels([], ["bug"])).toBe(false);
  });
});

describe("triageStateFromRow", () => {
  const row = {
    status: "done",
    result: { summary: "s", approach: "a", category: "bug", severity: "low", files: [] },
    error: null,
    model: "anthropic:claude-sonnet-4",
    sourceUpdatedAt: new Date(UPDATED),
  };

  it("reads a finished row", () => {
    const state = triageStateFromRow(row);
    expect(state.status).toBe("done");
    expect(state.result?.summary).toBe("s");
    expect(state.sourceUpdatedAt).toBe(UPDATED);
  });

  it("reports a finished row whose answer cannot be read as an error", () => {
    const state = triageStateFromRow({ ...row, result: { summary: "s" } });
    expect(state.status).toBe("error");
    expect(state.result).toBeNull();
  });

  it("keeps an error row's message", () => {
    const state = triageStateFromRow({ ...row, status: "error", result: null, error: "boom" });
    expect(state).toMatchObject({ status: "error", error: "boom" });
  });

  it("reports a pending run that went stale as stopped", () => {
    const stale = new Date(Date.now() - 20 * 60_000);
    const state = triageStateFromRow(
      { ...row, status: "pending", result: null, updatedAt: stale },
      15 * 60_000,
    );
    expect(state).toMatchObject({
      status: "error",
      result: null,
      error: "The reading stopped before it finished.",
    });
    expect(
      triageStateFromRow(
        { ...row, status: "pending", result: null, updatedAt: new Date() },
        15 * 60_000,
      ).status,
    ).toBe("pending");
  });
});

describe("isPendingStale", () => {
  it("waits out the project's time limit and the one-minute grace", () => {
    const now = Date.parse("2026-01-02T00:00:00.000Z");
    expect(
      isPendingStale(
        { status: "pending", updatedAt: new Date(now - 15 * 60_000) },
        15 * 60_000,
        now,
      ),
    ).toBe(false);
    expect(
      isPendingStale(
        { status: "pending", updatedAt: new Date(now - 16 * 60_000 - 1) },
        15 * 60_000,
        now,
      ),
    ).toBe(true);
    expect(
      isPendingStale({ status: "done", updatedAt: new Date(now - 60 * 60_000) }, 15 * 60_000, now),
    ).toBe(false);
  });
});

describe("triageNeeded", () => {
  const fresh = new Date(Date.parse(UPDATED) + 10_000);

  it("needs a reading when there is no row", () => {
    expect(triageNeeded(null, UPDATED)).toBe(true);
  });

  it("is done once a row read this source", () => {
    expect(
      triageNeeded({ status: "done", sourceUpdatedAt: fresh, updatedAt: fresh }, UPDATED),
    ).toBe(false);
  });

  it("reads again when the issue changed since its reading", () => {
    const older = new Date(Date.parse(UPDATED) - 60_000);
    expect(
      triageNeeded({ status: "done", sourceUpdatedAt: older, updatedAt: older }, UPDATED),
    ).toBe(true);
  });

  it("does not retry an error until the issue changes or the user asks", () => {
    expect(
      triageNeeded({ status: "error", sourceUpdatedAt: fresh, updatedAt: fresh }, UPDATED),
    ).toBe(false);
  });

  it("reads again when a pending run went stale", () => {
    const stale = new Date(Date.now() - 10 * 60_000);
    expect(
      triageNeeded({ status: "pending", sourceUpdatedAt: fresh, updatedAt: stale }, UPDATED),
    ).toBe(true);
    expect(
      triageNeeded({ status: "pending", sourceUpdatedAt: fresh, updatedAt: new Date() }, UPDATED),
    ).toBe(false);
  });

  it("waits out the project's time limit before calling a pending run stale", () => {
    const fifteenMinutes = 15 * 60_000;
    const tenMinutesOld = new Date(Date.now() - 10 * 60_000);
    const twentyMinutesOld = new Date(Date.now() - 20 * 60_000);

    expect(
      triageNeeded(
        { status: "pending", sourceUpdatedAt: fresh, updatedAt: tenMinutesOld },
        UPDATED,
        fifteenMinutes,
      ),
    ).toBe(false);
    expect(
      triageNeeded(
        { status: "pending", sourceUpdatedAt: fresh, updatedAt: twentyMinutesOld },
        UPDATED,
        fifteenMinutes,
      ),
    ).toBe(true);
  });
});
