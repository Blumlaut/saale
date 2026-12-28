/**
 * What the coder panel's status read answers with.
 *
 * Browser-safe: the routes and the panel read the same shapes, so a column
 * cannot be renamed on the server without the client noticing.
 */

import type { ChatMode } from "./checkout";
import type { GitCommit, GitRemote } from "./git-status";
import type { ProjectKind } from "./project-kind";

/** How a project hands its chats their checkout. */
export type CoderChatMode = ChatMode;

/** One changed path as the panel lists it. */
export interface CoderChange {
  path: string;
  originalPath: string | null;
  /** Line counts, null for a binary file or an untracked one. */
  added: number | null;
  deleted: number | null;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  /** git could not merge this path: the worktree needs a decision. */
  conflicted: boolean;
}

/** One commit as the history lists it. */
export interface CoderCommit extends GitCommit {
  /** False when the branch's upstream does not have it, null when there is no upstream. */
  pushed: boolean | null;
}

/** A runnable script found in the worktree's manifest. */
export interface CoderScript {
  name: string;
  command: string;
  runCommand: string;
}

/** A remote the checkout pushes to and pulls from. */
export type CoderRemote = GitRemote;

/** A chat's checkout and everything git says about it. */
export interface CoderSessionStatus {
  worktree: { path: string; branch: string; baseSha: string; mode: ChatMode } | null;
  project: {
    id: string;
    name: string;
    slug: string;
    kind: ProjectKind;
    repoPath: string;
  } | null;
  branch: string;
  head: string;
  upstream: string;
  ahead: number;
  behind: number;
  changes: CoderChange[];
  commits: CoderCommit[];
  /** True when the branch has more history than this read carries. */
  commitsTruncated: boolean;
  remotes: CoderRemote[];
  /** How many stashes the repo holds. */
  stashes: number;
  scripts: CoderScript[];
  /** The chat is being removed, so there is no checkout to read. */
  deleting: boolean;
  /** Whether the viewer may manage the chat (owner or creator). */
  canManage?: boolean;
}
