/**
 * The GitHub thread a code project's page has open.
 *
 * The project page writes the open issue or pull request into its query string,
 * and the rail reads the same parameter to highlight the row, so the name and
 * the shape it holds live here. No database or node import: the rail and the
 * page are client components.
 */

/** The query parameter a code project page carries its open thread in. */
export const THREAD_PARAM = "thread";

/** The two GitHub things a project's rail lists. */
export const THREAD_KINDS = ["issue", "pr"] as const;

export type ThreadKind = (typeof THREAD_KINDS)[number];

/** One issue or pull request, by its kind and GitHub number. */
export interface ThreadRef {
  kind: ThreadKind;
  number: number;
}

/** A GitHub thread number, or null when the value is not one. */
export function parseThreadNumber(raw: string): number | null {
  if (!/^[1-9][0-9]*$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) ? number : null;
}

/** Whether a string names one of the kinds. */
export function isThreadKind(value: unknown): value is ThreadKind {
  return value === "issue" || value === "pr";
}

/** The query value for one thread, e.g. `issue-12`. */
export function threadParam(kind: ThreadKind, number: number): string {
  return `${kind}-${number}`;
}

/** The thread a query value names, or null for anything else. */
export function parseThreadParam(value: string | null | undefined): ThreadRef | null {
  if (!value) return null;
  const match = /^(issue|pr)-([1-9][0-9]*)$/.exec(value);
  if (!match) return null;
  const number = parseThreadNumber(match[2] ?? "");
  return number === null ? null : { kind: match[1] as ThreadKind, number };
}

/** The query string that carries an open thread, e.g. `?thread=pr-7`. */
export function threadQuery(kind: ThreadKind, number: number): string {
  return `?${THREAD_PARAM}=${encodeURIComponent(threadParam(kind, number))}`;
}

/** The query parameter that opens the issues or pull requests list. */
export const THREAD_LIST_PARAM = "list";

/** The two lists a code project shows beside its rail. */
export const THREAD_LIST_KINDS = ["issues", "pulls"] as const;

export type ThreadListKind = (typeof THREAD_LIST_KINDS)[number];

/** The list a query value names, or null for anything else. */
export function parseThreadListParam(value: string | null | undefined): ThreadListKind | null {
  return value === "issues" || value === "pulls" ? value : null;
}

/** The query string that opens one list, e.g. `?list=issues`. */
export function threadListQuery(kind: ThreadListKind): string {
  return `?${THREAD_LIST_PARAM}=${kind}`;
}

/** The kind of thread a list holds. */
export function threadKindOfList(kind: ThreadListKind): ThreadKind {
  return kind === "issues" ? "issue" : "pr";
}

/** What one list calls its threads. */
export function threadListLabels(kind: ThreadListKind) {
  return kind === "issues"
    ? { title: "Issues", one: "issue", many: "issues", repoPath: "issues" }
    : { title: "Pull requests", one: "pull request", many: "pull requests", repoPath: "pulls" };
}
