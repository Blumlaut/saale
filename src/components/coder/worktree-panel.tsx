"use client";

import { useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  ArrowDownToLine,
  Archive,
  ArchiveRestore,
  CloudDownload,
  ExternalLink,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequestCreate,
  Loader2,
  MoreVertical,
  Play,
  RefreshCw,
  SquareTerminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GlassPanel } from "@/components/ui/glass-panel";
import { SkeletonRegion, SkeletonRow } from "@/components/ui/skeleton";
import { FileBrowser } from "@/components/files/file-browser";
import { CloseTab, useFileTab } from "@/components/session/file-tab";
import { SessionPanel, type SessionPanelTab } from "@/components/session/session-panel";
import { cn } from "@/lib/utils";
import { oneOf, usePersistedState } from "@/hooks/use-persisted-state";
import { remoteHostName, repoWebUrl } from "@/lib/coder/remote-url";
import { BranchHeader } from "./branch-header";
import { ChangesView } from "./changes-view";
import { CommitDialog } from "./commit-dialog";
import { CommitDiffView } from "./commit-diff-view";
import { CommitList } from "./commit-list";
import { CreatePullRequestDialog } from "./create-pull-request-dialog";
import { PROVISIONING_STEP_COPY } from "./provisioning-copy";
import { RunView } from "./run-view";
import { SetupFailureNotice } from "./setup-failure-notice";
import { useGitActions } from "./use-git-actions";
import type {
  CoderCommit,
  CoderProvisioning,
  CoderPullRequest,
  CoderSessionState,
} from "./use-coder-data";

/** xterm is a large library, and the terminal view is often read without one open. */
const TerminalView = dynamic(() => import("./terminal-view").then((m) => m.TerminalView), {
  ssr: false,
});

/** The panel while the chat is on its way out: there is no checkout to read. */
function ClosingChat({ gone }: { gone: boolean }) {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-4 py-10 text-center"
    >
      {gone ? (
        <Trash2 className="text-muted-foreground/50 h-5 w-5" />
      ) : (
        <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
      )}
      <p className="text-xs font-medium">{gone ? "This chat was deleted" : "Deleting this chat"}</p>
      <p className="text-muted-foreground text-xs">
        {gone
          ? "Its worktree and branch are gone with it."
          : "Its worktree and branch are being removed."}
      </p>
    </div>
  );
}

function NoWorktree({ provisioning }: { provisioning: CoderProvisioning | null }) {
  // Building the workspace is what makes the worktree, so the panel names the
  // work instead of saying there is nothing yet.
  if (provisioning) {
    const copy = PROVISIONING_STEP_COPY[provisioning.step];
    return (
      <div role="status" className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
        <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
        <p className="text-xs font-medium">{copy.label}</p>
        <p className="text-muted-foreground text-xs">{copy.detail}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
      <GitBranch className="text-muted-foreground/50 h-5 w-5" />
      <p className="text-xs font-medium">No worktree yet</p>
      <p className="text-muted-foreground text-xs">
        It appears after this chat&apos;s first message.
      </p>
    </div>
  );
}

/** The main area while the chat's state is still being read. */
function WorktreeSkeleton() {
  return (
    <SkeletonRegion label="Reading the worktree" className="flex flex-col">
      {[0, 1, 2, 3].map((index) => (
        <SkeletonRow key={index} index={index} className="px-3 py-1.5" trailing />
      ))}
    </SkeletonRegion>
  );
}

/** The five views a coder chat's panel holds. Files and diffs sit beside them. */
type PanelView = "activity" | "files" | "terminal" | "history" | "run";

/**
 * The coder chat's panel, on the same `SessionPanel` as a plain chat.
 *
 * The shell, the rail and the sheet are shared; what differs is the content.
 * A plain chat's panel is about the conversation, this one is about a
 * checkout, and a documents chat's is about its folder. The tab strip is
 * hidden here because the footer picks the view instead: one primary action
 * for the state, then Files, Terminal, History and Run as quiet links.
 *
 * The setup failure notice sits above the header, because it is about the
 * checkout itself and not about one view of it.
 */
export function WorktreePanel({
  sessionId,
  state,
  loading,
  error,
  gone,
  onRefresh,
  refreshing,
  pullRequest,
  onLoadMoreCommits,
  loadingMoreCommits,
  collapsed = false,
  onExpand,
  onCollapse,
}: {
  sessionId: string;
  state: CoderSessionState | null;
  loading: boolean;
  error: string | null;
  /** The server no longer has this chat: it was deleted. */
  gone: boolean;
  onRefresh: () => void;
  refreshing: boolean;
  pullRequest: CoderPullRequest | null;
  onLoadMoreCommits: () => void;
  loadingMoreCommits: boolean;
  /** The panel is put away: only its rail shows. */
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const [view, setView] = usePersistedState<PanelView>("coder:panelView", "activity", {
    validate: oneOf("activity", "files", "terminal", "history", "run"),
  });
  const [diffTarget, setDiffTarget] = useState<{ commit: CoderCommit; path: string } | null>(null);
  const [activeCommitSha, setActiveCommitSha] = useState<string | null>(null);
  const [commitOpen, setCommitOpen] = useState(false);
  const [createPrOpen, setCreatePrOpen] = useState(false);
  const files = useFileTab({
    target: "user",
    rootPath: state?.worktree?.path ?? "",
    onClose: () => setView("files"),
  });

  const terminalRunRef = useRef<((command: string) => void) | null>(null);
  // A command asked for before the terminal has been opened waits for it.
  const pendingTerminalRun = useRef<string | null>(null);
  const actions = useGitActions(sessionId, onRefresh);

  const launchInTerminal = (command: string) => {
    if (terminalRunRef.current) terminalRunRef.current(command);
    else pendingTerminalRun.current = command;
    setView("terminal");
  };

  const closing = gone || state?.deleting === true;
  if (closing) {
    return (
      <GlassPanel className="flex h-full min-w-0 flex-col overflow-hidden">
        <ClosingChat gone={gone} />
      </GlassPanel>
    );
  }

  const hasRemote = (state?.remotes.length ?? 0) > 0;
  const origin = state?.remotes.find((remote) => remote.name === "origin") ?? state?.remotes[0];
  const remotePage = origin ? repoWebUrl(origin.url) : null;
  const remoteName = origin ? remoteHostName(origin.url) : null;
  const hasUpstream = (state?.upstream ?? "") !== "";
  const dirty = (state?.changes.length ?? 0) > 0;

  // The one action the state asks for. Everything else is in the menu.
  const primary: { label: string; onClick: () => void } | null = !state?.worktree
    ? null
    : dirty
      ? { label: "Commit…", onClick: () => setCommitOpen(true) }
      : state.ahead > 0
        ? { label: "Push", onClick: () => void actions.run({ action: "push" }) }
        : pullRequest
          ? {
              label: "View pull request",
              onClick: () => window.open(pullRequest.url, "_blank", "noreferrer"),
            }
          : hasRemote
            ? { label: "Create pull request", onClick: () => setCreatePrOpen(true) }
            : null;

  const activity =
    loading && !state ? (
      <WorktreeSkeleton />
    ) : error ? (
      <p className="text-destructive px-3 py-3 text-xs break-words">{error}</p>
    ) : !state?.worktree ? (
      <NoWorktree provisioning={state?.provisioning ?? null} />
    ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ChangesView sessionId={sessionId} state={state} actions={actions} />
      </div>
    );

  const openDiff = (commit: CoderCommit, path: string) => {
    setDiffTarget({ commit, path });
    setActiveCommitSha(commit.sha);
  };

  // The strip is hidden, so the file's close control rides in its view.
  const fileTab: SessionPanelTab | null = files.tab
    ? {
        ...files.tab,
        content: (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-end gap-1 border-b px-2 py-1">
              {files.tab.trailing}
            </div>
            {files.tab.content}
          </div>
        ),
      }
    : null;

  const tabs: SessionPanelTab[] = [
    {
      id: "activity",
      label: "Activity",
      icon: <GitBranch className="h-3.5 w-3.5" />,
      content: activity,
    },
    {
      id: "files",
      label: "Files",
      icon: <FolderTree className="h-3.5 w-3.5" />,
      content: state?.worktree ? (
        <FileBrowser
          target="user"
          rootPath={state.worktree.path}
          dense
          onOpenFile={(entry) => files.open(entry)}
        />
      ) : (
        <NoWorktree provisioning={state?.provisioning ?? null} />
      ),
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: <SquareTerminal className="h-3.5 w-3.5" />,
      content: (
        <TerminalView
          sessionId={sessionId}
          worktree={
            state?.worktree ? { path: state.worktree.path, branch: state.worktree.branch } : null
          }
          registerRun={(run) => {
            terminalRunRef.current = run;
            if (pendingTerminalRun.current !== null) {
              run(pendingTerminalRun.current);
              pendingTerminalRun.current = null;
            }
          }}
        />
      ),
    },
    {
      id: "history",
      label: "History",
      icon: <GitCommitHorizontal className="h-3.5 w-3.5" />,
      content: state?.worktree ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <CommitList
            sessionId={sessionId}
            commits={state.commits}
            upstream={state.upstream}
            remoteUrl={origin?.url ?? null}
            activeSha={activeCommitSha}
            truncated={state.commitsTruncated}
            loadingMore={loadingMoreCommits}
            onLoadMore={onLoadMoreCommits}
            onOpenFile={openDiff}
          />
        </div>
      ) : (
        <NoWorktree provisioning={state?.provisioning ?? null} />
      ),
    },
    {
      id: "run",
      label: "Run",
      icon: <Play className="h-3.5 w-3.5" />,
      content: state?.worktree ? (
        <RunView sessionId={sessionId} state={state} onRunScript={launchInTerminal} />
      ) : (
        <NoWorktree provisioning={state?.provisioning ?? null} />
      ),
    },
    ...(fileTab ? [fileTab] : []),
    ...(diffTarget
      ? [
          {
            id: "diff",
            label: "Diff",
            icon: <GitCommitHorizontal className="h-3.5 w-3.5" />,
            trailing: (
              <CloseTab
                label="Close the diff tab"
                onClose={() => {
                  setDiffTarget(null);
                  setActiveCommitSha(null);
                }}
              />
            ),
            content: (
              <CommitDiffView
                sessionId={sessionId}
                commit={diffTarget.commit}
                initialPath={diffTarget.path}
                onClose={() => {
                  setDiffTarget(null);
                  setActiveCommitSha(null);
                }}
              />
            ),
          },
        ]
      : []),
  ];

  // A file or a diff takes the panel, but the five views stay remembered.
  const value = files.tab ? "file" : diffTarget ? "diff" : view;

  const footer = (
    <div className="flex shrink-0 items-center gap-1 border-t px-2 py-2">
      {primary && (
        <Button className="min-w-0 flex-1" onClick={primary.onClick} disabled={actions.busy}>
          {primary.label}
        </Button>
      )}
      {(
        [
          ["activity", "Activity"],
          ["files", "Files"],
          ["terminal", "Terminal"],
          ["history", "History"],
          ["run", "Run"],
        ] as [PanelView, string][]
      ).map(([id, label]) => (
        <Button
          key={id}
          variant={view === id && !files.tab && !diffTarget ? "secondary" : "ghost"}
          size="xs"
          onClick={() => setView(id)}
          aria-pressed={view === id && !files.tab && !diffTarget}
        >
          {label}
        </Button>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              aria-label="More git actions"
              disabled={actions.busy}
            />
          }
        >
          <MoreVertical className="h-3.5 w-3.5" />
          <span className="hidden min-[400px]:inline">More</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuItem
            onClick={() => void actions.run({ action: "fetch" })}
            disabled={!hasRemote}
          >
            <CloudDownload className="h-3.5 w-3.5" />
            Fetch
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => void actions.run({ action: "pull" })}
            disabled={!hasUpstream}
          >
            <ArrowDownToLine className="h-3.5 w-3.5" />
            Pull
          </DropdownMenuItem>
          {hasUpstream && (
            <DropdownMenuItem
              onClick={() =>
                void actions.run({ action: "pull", rebase: true }, "Rebased on the remote")
              }
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              Pull and rebase
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => void actions.run({ action: "stash" })} disabled={!dirty}>
            <Archive className="h-3.5 w-3.5" />
            Stash changes
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => void actions.run({ action: "stash-pop" })}
            disabled={(state?.stashes ?? 0) === 0}
          >
            <ArchiveRestore className="h-3.5 w-3.5" />
            Restore stash
            {(state?.stashes ?? 0) > 0 && (
              <span className="text-muted-foreground ml-auto text-[10px] tabular-nums">
                {state?.stashes}
              </span>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => void actions.run({ action: "undo-commit" })}
            disabled={!state || state.commits.length === 0 || state.head === ""}
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo last commit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {pullRequest === null && (
            <DropdownMenuItem onClick={() => setCreatePrOpen(true)} disabled={!hasRemote}>
              <GitPullRequestCreate className="h-3.5 w-3.5" />
              Create pull request
            </DropdownMenuItem>
          )}
          {remotePage && (
            <DropdownMenuItem render={<a href={remotePage} target="_blank" rel="noreferrer" />}>
              <ExternalLink className="h-3.5 w-3.5" />
              Open repository in {remoteName ?? "the remote"}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <>
      <SessionPanel
        value={value}
        onValueChange={(id) => {
          if (id === "file") setView("files");
          else if (id === "diff") setView("history");
          else setView(id as PanelView);
        }}
        tabs={tabs}
        railTabs={tabs.slice(0, 5)}
        notice={<SetupFailureNotice failure={state?.setupFailure ?? null} />}
        header={
          state?.project ? (
            <div className="flex shrink-0 flex-col">
              <div className="flex shrink-0 items-center gap-2 border-b px-3 pt-2.5 pb-2">
                <span
                  className="min-w-0 flex-1 truncate text-sm font-medium"
                  title={state.project.slug}
                >
                  {state.project.name}
                </span>
                {state.worktree?.mode === "repo" && (
                  <span className="console-label shrink-0">shared</span>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Refresh the worktree"
                  title="Refresh the worktree"
                  onClick={onRefresh}
                  disabled={refreshing}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
                </Button>
              </div>
              {state.worktree && (
                <BranchHeader
                  sessionId={sessionId}
                  state={state}
                  actions={actions}
                  pullRequest={pullRequest}
                />
              )}
            </div>
          ) : undefined
        }
        footer={footer}
        showTabStrip={false}
        label="worktree panel"
        collapsed={collapsed}
        {...(onExpand ? { onExpand } : {})}
        {...(onCollapse ? { onCollapse } : {})}
      />
      {state && (
        <>
          <CommitDialog
            open={commitOpen}
            onOpenChange={setCommitOpen}
            state={state}
            actions={actions}
          />
          <CreatePullRequestDialog
            open={createPrOpen}
            onOpenChange={(next) => {
              setCreatePrOpen(next);
              if (!next) onRefresh();
            }}
            sessionId={sessionId}
            branch={state.branch}
          />
        </>
      )}
    </>
  );
}
