// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The git the panel offers: staging, the commit box, and where the branch
 * stands against its remote.
 *
 * These are the controls that write, so the test is about what reaches the
 * server, not about the markup: a commit that skips the stage step commits
 * nothing, and a "local" commit that is not marked is the whole complaint.
 */

const http = vi.hoisted(() => ({ fetchJson: vi.fn(), postJson: vi.fn() }));
vi.mock("@/lib/http", () => ({ fetchJson: http.fetchJson, postJson: http.postJson }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ChangesView } from "@/components/coder/changes-view";
import { useGitActions } from "@/components/coder/use-git-actions";
import type { CoderChange, CoderSessionState } from "@/components/coder/use-coder-data";

const STATE: CoderSessionState = {
  worktree: { path: "worktrees/saale/c-1", branch: "wt/c-1", baseSha: "sha", mode: "worktree" },
  project: {
    id: "project-1",
    name: "Saale",
    slug: "saale",
    kind: "code",
    repoPath: "projects/saale",
  },
  branch: "wt/c-1",
  head: "sha",
  upstream: "origin/main",
  ahead: 1,
  behind: 0,
  changes: [],
  commits: [],
  commitsTruncated: false,
  remotes: [{ name: "origin", url: "git@github.com:acme/saale.git" }],
  stashes: 0,
  scripts: [],
  provisioning: null,
  setupFailure: null,
  deleting: false,
};

function change(path: string, overrides: Partial<CoderChange> = {}): CoderChange {
  return {
    path,
    originalPath: null,
    added: 1,
    deleted: 0,
    staged: false,
    unstaged: true,
    untracked: false,
    conflicted: false,
    ...overrides,
  };
}

function renderView(state: Partial<CoderSessionState> = {}) {
  function Harness() {
    const actions = useGitActions("s-1", () => {});
    return <ChangesView sessionId="s-1" state={{ ...STATE, ...state }} actions={actions} />;
  }
  return render(<Harness />);
}

beforeEach(() => {
  vi.clearAllMocks();
  http.fetchJson.mockResolvedValue({ diff: "" });
  http.postJson.mockResolvedValue({ ok: true });
});

describe("ChangesView: the change list", () => {
  it("lists staged and unstaged paths in one list, with no staged split", () => {
    renderView({
      changes: [change("src/staged.ts", { staged: true, unstaged: false }), change("src/loose.ts")],
    });

    expect(screen.getByText("staged.ts")).toBeTruthy();
    expect(screen.getByText("loose.ts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stage all" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unstage all" })).toBeNull();
  });

  it("says a conflicted file needs a decision instead of offering a diff alone", () => {
    renderView({ changes: [change("src/merged.ts", { conflicted: true })] });

    fireEvent.click(screen.getByTitle("src/merged.ts"));

    expect(screen.getByText(/git could not merge this file/)).toBeTruthy();
  });
});

describe("ChangesView: reading a diff", () => {
  it("reads no diff until a file is unfolded, then only that file's", async () => {
    renderView({ changes: [change("src/loose.ts"), change("src/other.ts")] });
    expect(http.fetchJson).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("src/loose.ts"));

    await waitFor(() => expect(http.fetchJson).toHaveBeenCalledTimes(1));
    expect(http.fetchJson).toHaveBeenCalledWith("/api/coder/sessions/s-1/diff?path=src%2Floose.ts");
  });
});
