// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The right-hand worktree panel.
 *
 * It is the panel that says what a chat's checkout holds, so it is also the one
 * that has to say when the checkout is missing its install: a failed setup
 * script leaves a working tree that looks fine in every other view. The warning
 * sits above the tabs, because it is about the checkout and not about one view
 * of it.
 */

vi.mock("@/components/coder/use-ports", () => ({
  usePorts: () => ({ data: null, error: null, load: () => {}, stop: async () => {} }),
}));

// Monaco needs a real layout pass; the panel only has to reach it.
vi.mock("@/components/editor/monaco-diff-view", () => ({
  MonacoDiffView: () => <div data-testid="monaco-diff" />,
}));

const http = vi.hoisted(() => ({ fetchJson: vi.fn() }));
vi.mock("@/lib/http", () => ({ fetchJson: http.fetchJson }));

// The terminal opens a stream and the file browser lists a directory. Neither
// has anything to do with the warning, so both stand in as empty boxes.
vi.mock("@/components/coder/terminal-view", () => ({
  TerminalView: () => <div data-testid="terminal" />,
}));
vi.mock("@/components/files/file-browser", () => ({
  FileBrowser: ({ onOpenFile }: { onOpenFile?: (entry: FileEntry) => void }) => (
    <button
      type="button"
      onClick={() =>
        onOpenFile?.({
          name: "notes.md",
          path: "worktrees/saale/c-1/notes.md",
          kind: "file",
          size: 12,
          modified: 0,
          writable: true,
        })
      }
    >
      open notes
    </button>
  ),
}));
vi.mock("@/components/files/file-view", () => ({
  FileView: ({ entry }: { entry: FileEntry }) => <div data-testid="file-view">{entry.name}</div>,
}));

import { WorktreePanel } from "@/components/coder/worktree-panel";
import { DEFAULT_TOOL_CONFIG } from "@/lib/pi/tool-config";
import type { CoderSessionState } from "@/components/coder/use-coder-data";
import type { FileEntry } from "@/lib/files/types";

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
  upstream: "",
  ahead: 0,
  behind: 0,
  changes: [],
  commits: [],
  commitsTruncated: false,
  remotes: [],
  stashes: 0,
  scripts: [],
  provisioning: null,
  setupFailure: null,
  deleting: false,
};

const PANEL_PROPS = {
  pullRequest: null,
  onLoadMoreCommits: () => {},
  loadingMoreCommits: false,
};

function openHistory() {
  fireEvent.click(screen.getByRole("tab", { name: "Project" }));
}

function renderPanel(state: CoderSessionState | null, gone = false) {
  return render(
    <WorktreePanel
      sessionId="s-1"
      state={state}
      loading={false}
      error={null}
      gone={gone}
      onRefresh={() => {}}
      refreshing={false}
      {...PANEL_PROPS}
    />,
  );
}

describe("WorktreePanel: a commit in the list", () => {
  beforeEach(() => {
    http.fetchJson.mockReset();
  });

  const commit = {
    sha: "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0",
    shortSha: "a1b2c3d",
    subject: "read a tool's icon from the catalog once",
    date: new Date().toISOString(),
    author: "Ada",
    refs: [],
    pushed: true,
  };

  function mockCommitDiff() {
    http.fetchJson.mockImplementation((url: string) => {
      if (url.includes("path=")) {
        return Promise.resolve({
          path: "src/app.ts",
          binary: false,
          original: "one\n",
          modified: "two\n",
        });
      }
      return Promise.resolve({
        files: [{ path: "src/app.ts", originalPath: null, status: "M", added: 1, deleted: 1 }],
      });
    });
  }

  it("unfolds its files in place, and opens a file's diff from there", async () => {
    mockCommitDiff();
    renderPanel({ ...STATE, commits: [commit] });
    openHistory();

    // Folded, so the panel asks git for nothing.
    expect(http.fetchJson).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle(commit.sha));

    expect(await screen.findByText("app.ts")).toBeTruthy();
    expect(http.fetchJson).toHaveBeenCalledWith(expect.stringContaining(`sha=${commit.sha}`));

    fireEvent.click(screen.getByText("app.ts"));

    expect(await screen.findByTestId("monaco-diff")).toBeTruthy();
    await waitFor(() =>
      expect(http.fetchJson).toHaveBeenCalledWith(expect.stringContaining(`path=src%2Fapp.ts`)),
    );
  });

  it("shows a committed image instead of its binary note", async () => {
    // Its own sha: the file list is cached per session and sha, and the
    // previous test already filled that entry with different files.
    const imageCommit = {
      ...commit,
      sha: "b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1",
      shortSha: "b2c3d4e",
    };
    http.fetchJson.mockImplementation((url: string) =>
      url.includes("path=")
        ? Promise.resolve({
            path: "shots/a.png",
            binary: true,
            original: null,
            modified: null,
            preview: { sha: imageCommit.sha, path: "shots/a.png" },
          })
        : Promise.resolve({
            files: [
              { path: "shots/a.png", originalPath: null, status: "A", added: null, deleted: null },
            ],
          }),
    );
    renderPanel({ ...STATE, commits: [imageCommit] });
    openHistory();

    fireEvent.click(screen.getByTitle(imageCommit.sha));
    fireEvent.click(await screen.findByText("a.png"));

    const image = await screen.findByRole("img", { name: "a.png" });
    expect(image).toHaveAttribute(
      "src",
      `/api/coder/sessions/s-1/blob?path=shots%2Fa.png&sha=${imageCommit.sha}`,
    );
    expect(screen.queryByText("Binary file")).toBeNull();
  });

  it("keeps the unfolded commit when another view is opened", async () => {
    // Its own sha, for the same cached file list as the image test above.
    const keptCommit = {
      ...commit,
      sha: "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2",
      shortSha: "c3d4e5f",
    };
    mockCommitDiff();
    renderPanel({ ...STATE, commits: [keptCommit] });
    openHistory();

    fireEvent.click(screen.getByTitle(keptCommit.sha));
    expect(await screen.findByText("app.ts")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    fireEvent.click(screen.getByRole("tab", { name: "Project" }));

    // A panel that unmounted would come back folded, and would ask git again.
    expect(screen.getByText("app.ts")).toBeTruthy();
    expect(http.fetchJson).toHaveBeenCalledTimes(1);
  });
});

describe("WorktreePanel: a file from the Files tab", () => {
  it("opens it in the panel, and closes back to the browser", async () => {
    renderPanel(STATE);

    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    fireEvent.click(screen.getByRole("button", { name: "open notes" }));

    // The editor gets the panel's width, which a sheet would not.
    expect(await screen.findByTestId("file-view")).toHaveTextContent("notes.md");
    expect(screen.getByRole("button", { name: "Close the file tab" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download notes.md" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close the file tab" }));

    expect(screen.queryByTestId("file-view")).toBeNull();
    expect(screen.getByRole("button", { name: "open notes" })).toBeTruthy();
  });
});

describe("WorktreePanel: a failed setup script", () => {
  it("says nothing when the checkout was built cleanly", () => {
    renderPanel(STATE);

    expect(screen.queryByText("Setup did not finish")).toBeNull();
  });

  it("warns above the header, so no view can hide it", async () => {
    renderPanel({
      ...STATE,
      setupFailure: {
        exitCode: 127,
        output: "sh: 1: npm: not found",
        failedAt: new Date().toISOString(),
      },
    });

    expect(screen.getByText("Setup did not finish")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show the setup error" }));

    expect(await screen.findByText("Error code 127")).toBeTruthy();
    expect(screen.getByText(/npm: not found/)).toBeTruthy();
  });
});

describe("WorktreePanel: the first read", () => {
  it("announces that the worktree is loading until its state arrives", () => {
    // An earlier tab in another test must not keep this one off screen.
    window.localStorage.clear();
    const { rerender } = render(
      <WorktreePanel
        sessionId="s-1"
        state={null}
        loading
        error={null}
        gone={false}
        onRefresh={() => {}}
        refreshing={false}
        {...PANEL_PROPS}
      />,
    );

    expect(screen.getByRole("status", { name: "Reading the worktree" })).toBeTruthy();

    rerender(
      <WorktreePanel
        sessionId="s-1"
        state={STATE}
        loading={false}
        error={null}
        gone={false}
        onRefresh={() => {}}
        refreshing={false}
        {...PANEL_PROPS}
      />,
    );

    expect(screen.queryByRole("status", { name: "Reading the worktree" })).toBeNull();
  });
});

describe("WorktreePanel: a chat on its way out", () => {
  it("says the chat is being deleted instead of showing the checkout", () => {
    renderPanel({ ...STATE, worktree: null, deleting: true });

    expect(screen.getByText("Deleting this chat")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
  });

  it("says the chat was deleted once the server no longer has it", () => {
    renderPanel(null, true);

    expect(screen.getByText("This chat was deleted")).toBeTruthy();
  });
});

describe("WorktreePanel: the tools tab", () => {
  it("offers the project's switches and reports a flip", () => {
    const onToggleTool = vi.fn();
    render(
      <WorktreePanel
        sessionId="s-1"
        state={STATE}
        loading={false}
        error={null}
        gone={false}
        onRefresh={() => {}}
        refreshing={false}
        {...PANEL_PROPS}
        toolConfig={DEFAULT_TOOL_CONFIG}
        onToggleTool={onToggleTool}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    fireEvent.click(screen.getByRole("switch", { name: "Web" }));

    expect(onToggleTool).toHaveBeenCalledWith("web");
  });

  it("has no tools tab until the project's tools load", () => {
    renderPanel(STATE);

    expect(screen.queryByRole("tab", { name: "Tools" })).toBeNull();
  });
});
