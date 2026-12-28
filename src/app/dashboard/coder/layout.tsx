"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { FolderGit2, PanelRight, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChatInterface } from "@/components/chat/chat-interface";
import { MobileNavSheet } from "@/components/layout/mobile-nav-sheet";
import { SessionSidebar, projectUp } from "@/components/chat/session-sidebar";
import { ProjectsIndex } from "@/components/coder/projects-index";
import { ProjectPage } from "@/components/coder/project-page";
import { ProjectSettingsSheet } from "@/components/coder/project-settings-sheet";
import { ProjectDocuments } from "@/components/coder/project-documents";
import { ProvisioningNotice } from "@/components/coder/provisioning-notice";
import { WorktreePanel } from "@/components/coder/worktree-panel";
import { ProjectDocsPanel } from "@/components/coder/project-docs-panel";
import { ProjectDocsRail } from "@/components/coder/project-docs-rail";
import { ProjectCodeRail } from "@/components/coder/project-code-rail";
import { ProjectIssuePane } from "@/components/coder/project-issue-pane";
import { ProjectStatusPane } from "@/components/coder/project-status-pane";
import { ProjectThreadsPane } from "@/components/coder/project-threads-pane";
import { useProjectHeader } from "@/components/coder/use-project-header";
import { useChatToolConfig } from "@/hooks/use-chat-tool-config";
import { DOC_PARAM } from "@/lib/coder/doc-path";
import {
  parseThreadListParam,
  parseThreadParam,
  THREAD_LIST_PARAM,
  THREAD_PARAM,
} from "@/lib/coder/issue-path";
import { githubRepoFromRemote } from "@/lib/coder/remote-url";
import {
  usePullRequest,
  useSessionState,
  useCoderChatStarter,
} from "@/components/coder/use-coder-data";
import { CHAT_MIN_WIDTH, useResizableWidth, panelCeiling } from "@/hooks/use-resizable-width";
import { ROW_WORK_POLL_MS } from "@/hooks/use-row-work-poll";
import { useElementWidth } from "@/hooks/use-element-width";
import { useMinWidth } from "@/hooks/use-min-width";
import { isBoolean, usePersistedState } from "@/hooks/use-persisted-state";
import { PanelResizeHandle, PanelResizeSpacer } from "@/components/layout/panel-resize-handle";
import { SESSION_RAIL_WIDTH, SessionPanelSheet } from "@/components/session/session-panel";
import { cn } from "@/lib/utils";

/** How often an open coder chat re-reads its worktree while visible. */
const WORKTREE_POLL_MS = 20_000;

/** How often it re-reads while the workspace is still being built. */
const PROVISIONING_POLL_MS = 2_000;

/** How much history the panel reads at a time, and how much one "load more" adds. */
const COMMITS_PAGE = 20;

/** The ceiling the server enforces on one history read. */
const MAX_COMMITS = 200;

/** The width at which the worktree panel is a column beside the chat. */
const PANEL_COLUMN_BREAKPOINT = 1024;

/** The worktree panel's width, remembered per browser. */
const WORKTREE_PANEL = {
  storageKey: "saale.coder.panelWidth",
  label: "Resize the worktree panel",
  defaultWidth: 320,
  minWidth: 280,
  maxWidth: 720,
  handle: "left",
} as const;

/** The chat list's width, remembered per browser. */
const CHAT_SIDEBAR = {
  storageKey: "saale:ui:coder:chatSidebarWidth",
  label: "Resize coder chat list",
  defaultWidth: 256,
  minWidth: 180,
  maxWidth: 400,
  handle: "right",
} as const;

/** The controls a folded panel needs. The sheet passes none of them. */
interface DoorPanelFold {
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}

export default function CoderLayout() {
  const pathname = usePathname();
  const startChat = useCoderChatStarter();
  const segments = pathname.split("/").filter(Boolean);
  const projectId = segments[2] ?? null;
  const sessionId = segments[3] ?? null;

  // Bumped whenever the panel should re-read git: the poll, a focus, the
  // refresh button, and every time a run starts so the first changes appear
  // without waiting for the next tick.
  const [refreshKey, setRefreshKey] = useState(0);
  const reload = useCallback(() => setRefreshKey((value) => value + 1), []);
  // How far back the history goes, and whether the last raise is still loading.
  const [commitLimit, setCommitLimit] = useState(COMMITS_PAGE);
  const [loadingMoreCommits, setLoadingMoreCommits] = useState(false);
  const { state, loading, error, gone } = useSessionState(sessionId, refreshKey, commitLimit);
  const { pullRequest } = usePullRequest(sessionId, refreshKey);

  // Another chat has its own history, so the next one opens at the top again.
  useEffect(() => {
    setCommitLimit(COMMITS_PAGE);
    setLoadingMoreCommits(false);
  }, [sessionId]);

  useEffect(() => {
    if (!loading) setLoadingMoreCommits(false);
  }, [loading]);

  const loadMoreCommits = useCallback(() => {
    setLoadingMoreCommits(true);
    setCommitLimit((value) => Math.min(value + COMMITS_PAGE, MAX_COMMITS));
  }, []);

  // The step, not the record: every poll re-fetches, so depending on the
  // object would restart the timer on each answer and never keep a cadence.
  const provisioningStep = state?.provisioning?.step ?? null;

  // A build that ran the setup script and failed. The worktree panel carries
  // it, because that is the panel that says what the checkout is missing, and on
  // phones that panel is behind a button, so the button wears the warning too.
  const setupFailure = state?.setupFailure ?? null;

  useEffect(() => {
    if (!sessionId) return;
    // Building a workspace is a minute-long event, not a background change: the
    // panel's empty state has to stop claiming there is nothing there. A chat
    // being deleted has to stop showing its worktree the same way.
    const every = state?.deleting
      ? ROW_WORK_POLL_MS
      : provisioningStep
        ? PROVISIONING_POLL_MS
        : WORKTREE_POLL_MS;
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, every);
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [sessionId, reload, provisioningStep, state?.deleting]);

  const [measureRow, rowWidth] = useElementWidth();

  // The panel is a column the user can put away; it stays mounted while hidden
  // so a shell opened in Terminal is still running when it comes back.
  const [panelOpen, setPanelOpen] = usePersistedState("coder:panelOpen", true, {
    validate: isBoolean,
  });
  // The phone's copy of the panel, which is a sheet rather than a column.
  const [panelSheetOpen, setPanelSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Below lg the worktree panel is a sheet, so the list keeps the room it would
  // otherwise hand to a column the window cannot show.
  const panelColumn = useMinWidth(PANEL_COLUMN_BREAKPOINT);
  const coderChatSidebar = useResizableWidth({
    ...CHAT_SIDEBAR,
    // The worktree panel keeps its opening width beside the list.
    maxWidth: panelCeiling(
      rowWidth,
      CHAT_MIN_WIDTH + (panelColumn ? WORKTREE_PANEL.defaultWidth : 0),
      CHAT_SIDEBAR,
    ),
  });

  // An ultrawide leaves room for a worktree panel past the fixed ceiling, so the
  // ceiling is whatever the row holds beyond a usable chat.
  const panel = useResizableWidth({
    ...WORKTREE_PANEL,
    maxWidth: panelCeiling(rowWidth, coderChatSidebar.width + CHAT_MIN_WIDTH, WORKTREE_PANEL),
  });

  const newChat = useCallback(() => {
    if (projectId) startChat(projectId);
  }, [projectId, startChat]);

  // The kind decides the page, so it comes from the project itself: a
  // documents project keeps one rail whether a document, a chat or nothing is
  // open beside it, and that has to hold before a chat has ever opened.
  const header = useProjectHeader(projectId);
  const { toolConfig, toggleTool } = useChatToolConfig(sessionId);
  const kind = header.project?.kind ?? state?.project?.kind ?? null;
  const docsProject = kind === "docs";
  const params = useSearchParams();
  const activeDoc = params.get(DOC_PARAM);
  const activeThread = parseThreadParam(params.get(THREAD_PARAM));
  const activeList = parseThreadListParam(params.get(THREAD_LIST_PARAM));
  // A code project whose remote is a public GitHub repository gets the issue
  // rail a documents project gets its folder rail, for its owner alone.
  const githubRepo = docsProject ? null : githubRepoFromRemote(header.project?.originUrl ?? null);
  const githubProject = !docsProject && githubRepo !== null && header.project?.isOwner === true;

  if (!projectId) return <ProjectsIndex />;

  const settingsTrigger = (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label="Project settings"
      onClick={() => setSettingsOpen(true)}
    >
      <Settings className="h-4 w-4" />
    </Button>
  );

  const settingsSheet = (
    <ProjectSettingsSheet
      projectId={projectId}
      open={settingsOpen}
      onOpenChange={setSettingsOpen}
      onSaved={header.reload}
    />
  );

  // A code project with no GitHub repo has a page of its own beside its chats.
  // A documents project reads its folder in place, and a GitHub project its
  // issues, so both run through the tree below either way.
  if (!sessionId && !docsProject && !githubProject) {
    return (
      <>
        <ProjectPage
          projectId={projectId}
          project={header.project}
          error={header.error}
          onNewChat={newChat}
          headerAction={settingsTrigger}
        />
        {settingsSheet}
      </>
    );
  }

  // A documents project reads its folder and chats in one rail, a GitHub
  // project its issues, pull requests and chats, and any other project its
  // chats. All are the same column, so learning what a project is changes what
  // the rail holds without moving anything beside it.
  const chatRail =
    docsProject && header.project ? (
      <ProjectDocsRail
        project={header.project}
        activeDoc={activeDoc}
        activeSessionId={sessionId ?? undefined}
        className="min-h-0 w-full flex-1"
      />
    ) : githubProject && githubRepo && header.project ? (
      <ProjectCodeRail
        project={header.project}
        repo={githubRepo}
        activeThread={activeThread}
        activeList={activeList}
        activeSessionId={sessionId ?? undefined}
        className="min-h-0 w-full flex-1"
      />
    ) : (
      <SessionSidebar
        projectId={projectId}
        {...(sessionId ? { activeSessionId: sessionId } : {})}
        onNewChat={newChat}
        up={projectUp(projectId)}
      />
    );

  // The sheet on a phone and the rail on a desktop show the same panel; only the
  // rail can be folded, so its controls are what a caller adds.
  const projectPanel = (fold: DoorPanelFold = {}) =>
    docsProject && state?.project ? (
      <ProjectDocsPanel
        key={sessionId}
        projectId={projectId}
        rootPath={state.project.repoPath}
        {...fold}
      />
    ) : sessionId ? (
      <WorktreePanel
        key={sessionId}
        sessionId={sessionId}
        state={state}
        loading={loading}
        error={error}
        gone={gone}
        onRefresh={reload}
        refreshing={loading}
        pullRequest={pullRequest}
        onLoadMoreCommits={loadMoreCommits}
        loadingMoreCommits={loadingMoreCommits}
        {...(header.project?.isOwner ? { toolConfig, onToggleTool: toggleTool } : {})}
        {...fold}
      />
    ) : null;

  // A chat on its way out has no tabs to offer, so the panel says what is
  // happening instead of folding down to its rail.
  const panelUp = panelOpen || gone || state?.deleting === true;

  // One rail column every kind shares, so learning the kind cannot move the
  // page. A phone with nothing open in a documents or GitHub project gets the
  // rail: a document, a thread, a list or a chat takes the screen for itself.
  const railClass = cn(
    "relative min-h-0 md:flex md:shrink-0 md:w-(--chat-rail-width)",
    (docsProject && !activeDoc && !sessionId) ||
      (githubProject && !activeThread && !activeList && !sessionId)
      ? "flex flex-1 md:flex-none"
      : "hidden md:flex",
  );
  // The reader says nothing until something is picked, so a phone opens on the
  // rail and waits for one.
  const hideReaderOnPhone =
    (docsProject && !sessionId && !activeDoc) ||
    (githubProject && !sessionId && !activeThread && !activeList);

  return (
    <div className="full-bleed flex min-h-0 flex-1 flex-col">
      <div ref={measureRow} className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className={railClass}
          style={{ "--chat-rail-width": `${coderChatSidebar.width}px` } as CSSProperties}
        >
          <PanelResizeHandle handle={coderChatSidebar.handleProps} placement="edge" />
          {chatRail}
        </div>

        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col md:ml-3",
            hideReaderOnPhone && "hidden md:flex",
          )}
        >
          {sessionId ? (
            <ChatInterface
              key={sessionId}
              sessionId={sessionId}
              onNewChat={newChat}
              hideTemporaryToggle
              goneHref={`/dashboard/coder/${projectId}`}
              renderWaitingNotice={(waiting) => (
                <ProvisioningNotice sessionId={sessionId} waiting={waiting} />
              )}
              mobileListTrigger={
                <MobileNavSheet
                  triggerLabel="Open chat list"
                  rail={chatRail}
                  trigger={
                    <span className="hover:bg-accent/60 inline-flex h-8 w-8 items-center justify-center rounded transition-colors">
                      <FolderGit2 className="h-4 w-4" />
                    </span>
                  }
                />
              }
              headerActions={
                <>
                  <div className="lg:hidden">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="relative h-8 w-8 md:h-9 md:w-9"
                      aria-label={
                        docsProject
                          ? "Open documents panel"
                          : setupFailure
                            ? "Open worktree panel, the setup script failed"
                            : "Open worktree panel"
                      }
                      onClick={() => setPanelSheetOpen(true)}
                    >
                      <PanelRight className="h-4 w-4" />
                      {/* The panel is behind this button on a phone, so the
                      warning it holds has to show from here. */}
                      {setupFailure && (
                        <span className="bg-destructive absolute top-1 right-1 size-1.5 rounded-full" />
                      )}
                    </Button>
                  </div>
                  <SessionPanelSheet
                    open={panelSheetOpen}
                    onOpenChange={setPanelSheetOpen}
                    title={docsProject ? "Documents" : "Worktree"}
                  >
                    {projectPanel()}
                  </SessionPanelSheet>
                </>
              }
            />
          ) : docsProject && header.project ? (
            <ProjectDocuments project={header.project} />
          ) : githubProject && githubRepo && header.project ? (
            activeThread ? (
              <ProjectIssuePane
                key={`${projectId}-${activeThread.kind}-${activeThread.number}`}
                project={header.project}
                repo={githubRepo}
                thread={activeThread}
              />
            ) : activeList ? (
              <ProjectThreadsPane
                key={`${projectId}-${activeList}`}
                project={header.project}
                repo={githubRepo}
                list={activeList}
              />
            ) : (
              <ProjectStatusPane project={header.project} headerAction={settingsTrigger} />
            )
          ) : null}
        </div>

        {/* Drag to widen the worktree panel; arrow keys do the same from the
            keyboard and the width survives a reload. */}
        {!sessionId ? null : (
          <>
            {panelUp ? (
              <PanelResizeHandle
                handle={panel.handleProps}
                dragging={panel.dragging}
                className="hidden lg:flex"
              />
            ) : (
              <div className="hidden lg:block">
                <PanelResizeSpacer />
              </div>
            )}
            <div
              className="hidden shrink-0 lg:block"
              style={{ width: panelUp ? panel.width : SESSION_RAIL_WIDTH }}
            >
              {projectPanel({
                collapsed: !panelUp,
                onExpand: () => setPanelOpen(true),
                onCollapse: () => setPanelOpen(false),
              })}
            </div>
          </>
        )}
      </div>
      {settingsSheet}
    </div>
  );
}
