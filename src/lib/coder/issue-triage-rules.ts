/**
 * The triage model's question, its answer, and when an issue needs another
 * reading.
 *
 * Pure: the runner owns the database and the model, so this half is testable
 * without either.
 */

import { readAiJson } from "@/lib/pi/ai-json";
import type {
  IssueTriageResult,
  IssueTriageState,
  RepoThreadComment,
  RepoThreadSummary,
} from "./issue-types";

/** How much of a thread reaches the model. */
const MAX_PROMPT_CHARS = 14_000;

/** Comments included in the prompt, newest last. */
const MAX_PROMPT_COMMENTS = 15;

/** A pending row older than this is a triage that died, and may run again. */
export const PENDING_STALE_MS = 5 * 60_000;

/** Minutes a triage reading gets before it is stopped. */
export const DEFAULT_TRIAGE_TIMEOUT_MINUTES = 15;
export const MIN_TRIAGE_TIMEOUT_MINUTES = 1;
export const MAX_TRIAGE_TIMEOUT_MINUTES = 120;

/** What the model may call an issue. */
export const TRIAGE_CATEGORIES = ["bug", "feature", "question", "docs", "chore", "other"] as const;

/** How much an issue hurts. */
export const TRIAGE_SEVERITIES = ["low", "medium", "high"] as const;

/** A thread as the prompt reads it. */
export type PromptThread = Pick<
  RepoThreadSummary,
  "number" | "kind" | "title" | "body" | "labels" | "author" | "url" | "updatedAt"
> & { comments?: RepoThreadComment[] };

/** The message a triage chat starts with: the ask, the answer shape, the issue. */
export function triagePrompt(thread: PromptThread): string {
  const noun = thread.kind === "pr" ? "Pull request" : "Issue";
  const lines = [
    `Triage ${noun} #${thread.number} for this project.`,
    "",
    "Read the checkout to see what the issue points at. You can only read files.",
    "Your last message is one JSON object and nothing else:",
    '{"summary": string, "category": "bug"|"feature"|"question"|"docs"|"chore"|"other", "severity": "low"|"medium"|"high", "files": string[], "approach": string}',
    '"summary" is one or two sentences on what the issue asks for.',
    '"files" names the files in the checkout that the issue points at. Name only files that exist.',
    '"approach" is a short plan for the fix, or what has to be asked first when the issue is not actionable.',
    "",
    `${noun} #${thread.number}: ${thread.title}`,
    thread.url,
  ];
  const meta = [
    thread.author ? `Author: ${thread.author}` : null,
    thread.labels.length > 0 ? `Labels: ${thread.labels.join(", ")}` : null,
  ].filter(Boolean);
  if (meta.length > 0) lines.push(meta.join(" · "));

  const body = thread.body.trim();
  if (body) lines.push("", body);

  const comments = (thread.comments ?? []).slice(-MAX_PROMPT_COMMENTS);
  if (comments.length > 0) {
    lines.push("", "Comments:");
    for (const comment of comments) {
      lines.push(`- ${comment.author ?? "someone"}: ${comment.body.trim()}`);
    }
  }
  return lines.join("\n").slice(0, MAX_PROMPT_CHARS);
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** A model's JSON answer as a triage, or null when it is not one. */
export function parseTriageResult(value: unknown): IssueTriageResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const summary = text(raw.summary, 600);
  const approach = text(raw.approach, 2_000);
  if (!summary || !approach) return null;
  const files = Array.isArray(raw.files)
    ? raw.files
        .map((entry) => text(entry, 200))
        .filter((entry) => entry.length > 0)
        .slice(0, 12)
    : [];
  return {
    summary,
    category: oneOf(raw.category, TRIAGE_CATEGORIES, "other"),
    severity: oneOf(raw.severity, TRIAGE_SEVERITIES, "medium"),
    files,
    approach,
  };
}

/** The triage in a chat's last message, with any prose or fence around it. */
export function parseTriageAnswer(answer: string): IssueTriageResult | null {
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
  return parseTriageResult(readAiJson(candidate, "issue-triage"));
}

/**
 * Whether an issue's labels let auto-triage read it.
 *
 * An empty filter reads every open issue; otherwise one matching label (any
 * case) is enough.
 */
export function matchesTriageLabels(
  issueLabels: readonly string[],
  filter: readonly string[],
): boolean {
  if (filter.length === 0) return true;
  const wanted = new Set(filter.map((label) => label.toLowerCase()));
  return issueLabels.some((label) => wanted.has(label.toLowerCase()));
}

/** Whether a pending row's run has been gone longer than its time limit allows. */
export function isPendingStale(
  row: { status: string; updatedAt: Date },
  timeoutMs: number = 0,
  now: number = Date.now(),
): boolean {
  return row.status === "pending" && now - row.updatedAt.getTime() > pendingStaleMs(timeoutMs);
}

/** A stored triage row as the rail and the pane read it. */
export function triageStateFromRow(
  row: {
    status: string;
    result: unknown;
    error: string | null;
    model: string | null;
    sourceUpdatedAt: Date;
    updatedAt?: Date;
  },
  timeoutMs: number = 0,
): IssueTriageState {
  const status = row.status === "done" || row.status === "error" ? row.status : "pending";
  const sourceUpdatedAt = row.sourceUpdatedAt.toISOString();
  if (
    status === "pending" &&
    row.updatedAt &&
    isPendingStale({ status: "pending", updatedAt: row.updatedAt }, timeoutMs)
  ) {
    return {
      status: "error",
      result: null,
      error: "The reading stopped before it finished.",
      model: row.model,
      sourceUpdatedAt,
    };
  }
  const result = status === "done" ? parseTriageResult(row.result) : null;
  if (status === "done" && !result) {
    return {
      status: "error",
      result: null,
      error: row.error ?? "The triage could not be read.",
      model: row.model,
      sourceUpdatedAt,
    };
  }
  return {
    status,
    result,
    error: row.error,
    model: row.model,
    sourceUpdatedAt,
  };
}

/**
 * How old a pending row may be before its run is taken for lost.
 *
 * The time limit bounds a live run, so a row can wait that long and still be
 * someone's work. The floor keeps a short limit from marking a live run stale.
 */
export function pendingStaleMs(timeoutMs: number = 0): number {
  return Math.max(PENDING_STALE_MS, timeoutMs + 60_000);
}

/**
 * Whether an issue needs a reading: none yet, one from before the issue last
 * changed, or a pending row whose run died.
 */
export function triageNeeded(
  row: { status: string; sourceUpdatedAt: Date; updatedAt: Date } | null | undefined,
  threadUpdatedAt: string,
  timeoutMs: number = 0,
): boolean {
  if (!row) return true;
  const source = Date.parse(threadUpdatedAt);
  if (!Number.isFinite(source) || row.sourceUpdatedAt.getTime() < source) return true;
  return isPendingStale(row, timeoutMs);
}
