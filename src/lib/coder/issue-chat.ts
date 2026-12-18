/**
 * The message a chat starts on when it is opened from a GitHub issue or pull
 * request.
 *
 * Client-side: the detail pane builds it from what it shows and posts it with
 * the chat, so no server round trip stands between the button and the chat.
 */

import type { IssueTriageResult, RepoThreadDetail, RepoThreadSummary } from "./issue-types";

/** How much of the thread reaches the chat's first message. */
const MAX_CHAT_THREAD_CHARS = 12_000;

/** A body longer than this leaves no room for the conversation. */
const MAX_CHAT_BODY_CHARS = 6_000;

/** Both the rail's summary and the pane's detail describe one. */
type PromptThread = Pick<
  RepoThreadSummary,
  "number" | "kind" | "title" | "body" | "labels" | "url"
> &
  Partial<Pick<RepoThreadDetail, "comments">>;

/** A chat title from the thread, short enough for the list. */
export function issueChatTitle(kind: PromptThread["kind"], number: number, title: string): string {
  const name = kind === "pr" ? `PR #${number}` : `#${number}`;
  return `${name} ${title}`.replace(/\s+/g, " ").trim().slice(0, 50);
}

/**
 * The first message of a chat opened on a thread.
 *
 * `approveFix` says the user accepted a triage's plan and wants it carried out;
 * without one the chat is asked to read the thread and work on it. `instructions`
 * carries what the user wants done, in their own words.
 */
export function issueChatPrompt(
  thread: PromptThread,
  options: {
    triage?: IssueTriageResult | null;
    approveFix?: boolean;
    instructions?: string;
  } = {},
): string {
  const noun = thread.kind === "pr" ? "pull request" : "issue";
  const lines: string[] = [
    `Work on this GitHub ${noun} in the project.`,
    "",
    `#${thread.number}: ${thread.title}`,
    thread.url,
  ];
  if (thread.labels.length > 0) lines.push(`Labels: ${thread.labels.join(", ")}`);

  const body = thread.body.trim();
  if (body) {
    lines.push(
      "",
      body.length > MAX_CHAT_BODY_CHARS ? `${body.slice(0, MAX_CHAT_BODY_CHARS)}\n\n…` : body,
    );
  }

  const comments = (thread.comments ?? []).slice(-20);
  if (comments.length > 0) {
    lines.push("", "Comments:");
    let used = lines.join("\n").length;
    const kept: string[] = [];
    for (const comment of [...comments].reverse()) {
      const line = `- ${comment.author ?? "someone"}: ${comment.body.trim()}`;
      if (kept.length > 0 && used + line.length + 1 > MAX_CHAT_THREAD_CHARS) break;
      kept.unshift(line);
      used += line.length + 1;
    }
    lines.push(...kept);
  }

  const threadText = lines.join("\n");
  const bounded =
    threadText.length > MAX_CHAT_THREAD_CHARS
      ? `${threadText.slice(0, MAX_CHAT_THREAD_CHARS)}\n\n…`
      : threadText;
  const triageLines: string[] = [];
  const triage = options.triage;
  if (triage) {
    triageLines.push(
      "",
      "Saale's triage:",
      `- Summary: ${triage.summary}`,
      `- Type: ${triage.category} · Severity: ${triage.severity}`,
    );
    if (triage.files.length > 0) triageLines.push(`- Likely files: ${triage.files.join(", ")}`);
    triageLines.push(`- Approach: ${triage.approach}`);
  }

  const instructionLines: string[] = [];
  const instructions = options.instructions?.trim();
  if (instructions) {
    instructionLines.push("", "Your instructions:", instructions);
  }

  const ask = options.approveFix
    ? "The user approved that approach. Implement the fix in your checkout, run what the repository uses to check it, and report what changed."
    : "Work on it in your checkout, run what the repository uses to check it, and report what changed. Ask before guessing at anything the thread leaves open.";
  return [bounded, ...triageLines, ...instructionLines, "", ask].join("\n");
}
