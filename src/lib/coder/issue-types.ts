/**
 * What the issue rail, the issue pane and the triage share.
 *
 * A leaf module: the rail renders these and the server produces them, so the
 * shapes live here.
 */

import type { ThreadKind } from "./issue-path";
import type { GithubRepoRef } from "./remote-url";

/** Threads one list read asks GitHub for, per kind. */
export const THREAD_LIST_PAGE_SIZE = 100;

/** One issue or pull request, as the rail lists it. */
export interface RepoThreadSummary {
  number: number;
  kind: ThreadKind;
  title: string;
  /** "open", "closed" or, for a pull request, "merged". */
  state: string;
  draft: boolean;
  author: string | null;
  /** The author's GitHub avatar, when GitHub names one. */
  avatarUrl: string | null;
  labels: string[];
  commentCount: number;
  /** The issue's own text, trimmed. The list carries it so triage needs no second read. */
  body: string;
  /** When GitHub last changed it, ISO. */
  updatedAt: string;
  url: string;
}

/** One comment on an issue or pull request. */
export interface RepoThreadComment {
  id: string;
  author: string | null;
  avatarUrl: string | null;
  body: string;
  createdAt: string;
}

/** An issue or pull request with its text and conversation. */
export interface RepoThreadDetail extends RepoThreadSummary {
  comments: RepoThreadComment[];
}

/** Saale's reading of one issue, as the triage model left it. */
export interface IssueTriageResult {
  /** One or two sentences on what the issue asks for. */
  summary: string;
  category: string;
  severity: string;
  /** Files or areas the issue points at, when it names any. */
  files: string[];
  /** What a fix would do, or what is missing before one can be written. */
  approach: string;
}

/** Where one issue's triage stands. */
export interface IssueTriageState {
  status: "pending" | "done" | "error";
  result: IssueTriageResult | null;
  error: string | null;
  /** The model that answered, as "provider:model". Null while pending. */
  model: string | null;
  /** GitHub's updated_at of the issue this reading looked at. */
  sourceUpdatedAt: string;
}

/** An issue or pull request pinned to a project's rail. */
export interface PinnedThread {
  kind: ThreadKind;
  number: number;
  /** Its title when it was pinned, for when the current list page lacks it. */
  title: string;
}

/** An issue as the rail lists it, with its triage when there is one. */
export interface RepoThreadWithTriage extends RepoThreadSummary {
  triage: IssueTriageState | null;
}

/** What a project's settings say about triage. */
export interface ProjectIssueSettings {
  triageEnabled: boolean;
  triageModel: string | null;
  triageLabels: string[];
}

/** The rail's answer: the repository, its threads, its pins and what went wrong. */
export interface ProjectIssuesList {
  repo: GithubRepoRef | null;
  threads: RepoThreadWithTriage[];
  pins: PinnedThread[];
  triage: ProjectIssueSettings;
  error: string | null;
}

/** The pane's answer: one thread with its comments and its triage. */
export interface ProjectThreadView {
  repo: GithubRepoRef | null;
  thread: RepoThreadDetail | null;
  triage: IssueTriageState | null;
  triageSettings: ProjectIssueSettings;
  error: string | null;
}
