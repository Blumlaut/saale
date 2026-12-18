import { describe, expect, it } from "vitest";
import { issueChatPrompt, issueChatTitle } from "@/lib/coder/issue-chat";
import type { IssueTriageResult, RepoThreadDetail } from "@/lib/coder/issue-types";

/** What a chat started from a GitHub thread opens with. */

const THREAD: RepoThreadDetail = {
  number: 42,
  kind: "issue",
  title: "Uploads fail on a flaky connection",
  state: "open",
  draft: false,
  author: "ann",
  avatarUrl: null,
  labels: ["bug", "upload"],
  commentCount: 1,
  body: "A dropped chunk is never retried.",
  updatedAt: "2026-01-02T00:00:00.000Z",
  url: "https://github.com/acme/saale/issues/42",
  comments: [
    {
      id: "1",
      author: "bob",
      avatarUrl: null,
      body: "Same on mobile data.",
      createdAt: "2026-01-02T01:00:00.000Z",
    },
  ],
};

const TRIAGE: IssueTriageResult = {
  summary: "The upload client gives up after the first dropped chunk.",
  category: "bug",
  severity: "high",
  files: ["src/lib/uploads.ts"],
  approach: "Retry failed chunks with backoff, up to five attempts.",
};

describe("issueChatPrompt", () => {
  it("carries the thread, its comments and its labels", () => {
    const message = issueChatPrompt(THREAD);

    expect(message).toContain("#42: Uploads fail on a flaky connection");
    expect(message).toContain(THREAD.url);
    expect(message).toContain("Labels: bug, upload");
    expect(message).toContain("A dropped chunk is never retried.");
    expect(message).toContain("- bob: Same on mobile data.");
    expect(message).not.toContain("Saale's triage");
  });

  it("adds the triage and asks to implement it when the fix is approved", () => {
    const message = issueChatPrompt(THREAD, { triage: TRIAGE, approveFix: true });

    expect(message).toContain("Saale's triage:");
    expect(message).toContain("Severity: high");
    expect(message).toContain("src/lib/uploads.ts");
    expect(message).toContain("Retry failed chunks with backoff");
    expect(message).toContain("The user approved that approach.");
  });

  it("keeps the newest comments and caps the thread text", () => {
    const comments = Array.from({ length: 25 }, (_, index) => ({
      id: String(index),
      author: "ann",
      avatarUrl: null,
      body: `comment ${index}`,
      createdAt: "2026-01-02T00:00:00.000Z",
    }));
    const message = issueChatPrompt({
      ...THREAD,
      body: "x".repeat(30_000),
      comments,
    });

    expect(message).not.toContain("comment 0");
    expect(message).toContain("comment 24");
    expect(message.length).toBeLessThan(14_000);
    expect(message).toContain("Work on it in your checkout");
  });

  it("adds the user's instructions to the ask", () => {
    const message = issueChatPrompt(THREAD, {
      instructions: "Focus on the retry path and add a regression test.",
    });

    expect(message).toContain("Your instructions:");
    expect(message).toContain("Focus on the retry path and add a regression test.");
    // The instructions land before the closing ask.
    expect(message.indexOf("Your instructions:")).toBeLessThan(
      message.indexOf("Work on it in your checkout"),
    );
  });

  it("ignores blank instructions", () => {
    const message = issueChatPrompt(THREAD, { instructions: "   " });

    expect(message).not.toContain("Your instructions:");
    expect(message).toBe(issueChatPrompt(THREAD));
  });

  it("names a pull request as one", () => {
    const message = issueChatPrompt({ ...THREAD, kind: "pr", number: 7 });

    expect(message).toContain("Work on this GitHub pull request in the project.");
    expect(message).toContain("#7: Uploads fail on a flaky connection");
    expect(message).toContain("Ask before guessing");
  });
});

describe("issueChatTitle", () => {
  it("names the thread by its number and keeps the list cap", () => {
    expect(issueChatTitle("issue", 42, "Uploads fail")).toBe("#42 Uploads fail");
    expect(
      issueChatTitle("pr", 7, "A title long enough to be cut off by the fifty character cap"),
    ).toHaveLength(50);
  });
});
