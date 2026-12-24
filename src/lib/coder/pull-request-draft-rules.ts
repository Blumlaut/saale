/**
 * The draft model's question and its answer.
 *
 * Pure: the runner owns the chat and the model, so this half is testable
 * without either. The shape follows triage: the model reads the checkout
 * itself, and its last message is one JSON object.
 */

import { readAiJson } from "@/lib/pi/ai-json";

/** A title and description the dialog handed over, before the forge sees them. */
export interface PullRequestDraft {
  title: string;
  body: string;
}

/** The branch the draft describes, and where it started from. */
export function pullRequestDraftPrompt(input: { branch: string; baseSha: string }): string {
  const range = input.baseSha ? `${input.baseSha}..HEAD` : "HEAD";
  return [
    `Write a pull request title and description for branch ${input.branch}.`,
    "",
    `Read the checkout to see what changed: run \`git log --oneline ${range}\` and \`git diff --stat ${range}\`, and read the files that changed. You can only read files.`,
    "Your last message is one JSON object and nothing else:",
    '{"title": string, "body": string}',
    '"title" is one line, under 72 characters, in the imperative mood, with no prefix like "feat:" and no trailing period.',
    '"body" is Markdown: one short summary paragraph, then a "## Changes" section with bullets for the notable changes.',
    "Describe only what the diff shows. Never invent tests, numbers or behaviour.",
  ].join("\n");
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** The draft in a model's last message, with any prose or fence around it. */
export function parsePullRequestDraftAnswer(answer: string): PullRequestDraft | null {
  const trimmed = answer.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const candidate =
    fenced?.[1] ??
    (trimmed.startsWith("{") && trimmed.endsWith("}")
      ? trimmed
      : start >= 0 && end > start
        ? trimmed.slice(start, end + 1)
        : trimmed);
  const raw = readAiJson(candidate, "pull-request-draft");
  const title = text(raw.title, 256);
  if (!title) return null;
  return { title, body: text(raw.body, 20_000) };
}
