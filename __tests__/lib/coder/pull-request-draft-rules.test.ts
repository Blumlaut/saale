import { describe, expect, it } from "vitest";
import {
  parsePullRequestDraftAnswer,
  pullRequestDraftPrompt,
} from "@/lib/coder/pull-request-draft-rules";

describe("pullRequestDraftPrompt", () => {
  it("asks the model to read the diff since the branch's base", () => {
    const prompt = pullRequestDraftPrompt({ branch: "wt/c1", baseSha: "abc123" });

    expect(prompt).toContain("git log --oneline abc123..HEAD");
    expect(prompt).toContain("git diff --stat abc123..HEAD");
    expect(prompt).toContain('{"title": string, "body": string}');
    expect(prompt).toContain("You can only read files.");
  });

  it("falls back to HEAD when the branch has no base", () => {
    expect(pullRequestDraftPrompt({ branch: "main", baseSha: "" })).toContain(
      "git log --oneline HEAD",
    );
  });
});

describe("parsePullRequestDraftAnswer", () => {
  it("reads a title and body from a fenced JSON answer", () => {
    expect(
      parsePullRequestDraftAnswer(
        '```json\n{"title": "Add the thing", "body": "## Changes\\n- x"}\n```',
      ),
    ).toEqual({ title: "Add the thing", body: "## Changes\n- x" });
  });

  it("reads a draft wrapped in prose", () => {
    expect(parsePullRequestDraftAnswer('Here you go: {"title": "Add the thing"} done')).toEqual({
      title: "Add the thing",
      body: "",
    });
  });

  it("is null without a usable title", () => {
    expect(parsePullRequestDraftAnswer("not json")).toBeNull();
    expect(parsePullRequestDraftAnswer('{"body": "only a body"}')).toBeNull();
    expect(parsePullRequestDraftAnswer('{"title": "  "}')).toBeNull();
  });
});
