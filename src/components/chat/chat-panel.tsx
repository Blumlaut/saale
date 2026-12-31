"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bot, FolderTree, Search, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ToolCategory } from "@/lib/pi/tool-categories";
import { FileBrowser } from "@/components/files/file-browser";
import {
  SessionPanel,
  SessionPanelSheet,
  type SessionPanelTab,
} from "@/components/session/session-panel";
import { useFileTab } from "@/components/session/file-tab";
import { SessionStatusTab } from "@/components/session/status-tab";
import { fetchJson, type FetchError } from "@/lib/http";
import type { FileEntry } from "@/lib/files/types";
import type { ShownFile } from "@/lib/chat/shown-file";
import type { Message } from "./types";
import type { ToolCategoryKey, ToolConfig } from "@/lib/pi/tool-categories";
import { AutomationsJobsLink, SessionLinksContent, type SessionLink } from "./session-links-panel";
import { useFeature, useFeatures } from "@/components/providers/features-provider";
import { ToolCategoryList } from "@/components/shared/tool-category-list";
import { availableToolCategories } from "@/lib/permissions/tool-gating";
import { isCategoryEnabled } from "@/lib/pi/tool-categories";
import { AgentsPanel } from "./agents-panel";

/** The Tools tab: a filter over the categories this account may use. */
export function ToolsTabContent({
  categories,
  config,
  onToggle,
}: {
  categories: readonly ToolCategory[];
  config: ToolConfig;
  onToggle: (category: ToolCategoryKey) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? categories.filter(
        (category) =>
          category.label.toLowerCase().includes(needle) ||
          category.description.toLowerCase().includes(needle),
      )
    : categories;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="relative shrink-0 px-3 pt-3 pb-2">
        <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-6 h-3.5 w-3.5 -translate-y-1/2" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter tools…"
          aria-label="Filter tools"
          className="h-8 pl-8 text-xs"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {shown.length === 0 ? (
          <p className="text-muted-foreground px-1 py-2 text-xs">No tools match “{query}”.</p>
        ) : (
          <ToolCategoryList categories={shown} config={config} onToggle={onToggle} />
        )}
      </div>
    </div>
  );
}

/** What `GET /api/chat/workspace-files?stat=1` answers: one file, and the root it sits in. */
export interface StatResponse {
  entry: FileEntry;
  root: string;
}

/**
 * The regular chat's panel: what the chat is, what it holds and what fires into
 * it, plus the workspace it reads and writes.
 *
 * The shell and the file tab are shared with the coder chat (`SessionPanel`),
 * so a tab, a strip and a close control read the same in both. What differs is
 * the content: a coder chat's panel is about a checkout, and this one is about
 * the conversation and its workspace.
 */
export function ChatPanel({
  sessionId,
  tab,
  onTabChange,
  links,
  sharedFile,
  messages,
  fileTarget,
  toolConfig,
  onToggleTool,
  collapsed = false,
  onExpand,
  onCollapse,
}: {
  sessionId: string;
  /** The tab shown, and the one the rail puts back. */
  tab: string;
  onTabChange: (id: string) => void;
  links: SessionLink[] | null;
  /** The file the chat last shared: it opens as a tab as it is shared. */
  sharedFile: ShownFile | null;
  /** The transcript as the chat has it, for what its turns cost. */
  messages: readonly Message[];
  /** The workspace this chat's files live in: the user's or the shared project's. */
  fileTarget: string | null;
  /** Which tools this chat may use, and how to change them. */
  toolConfig?: ToolConfig;
  onToggleTool?: (category: ToolCategoryKey) => void;
  /** The panel is put away: only its rail of tabs shows. */
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const categories = availableToolCategories(useFeatures());
  // The Agents tab needs both the feature and this chat's subagent switch.
  const hasSubagents =
    useFeature("subagents") && Boolean(toolConfig && isCategoryEnabled(toolConfig, "subagent"));
  const files = useFileTab({
    target: fileTarget ?? "user",
    onClose: () => {
      if (tab === "file") onTabChange("files");
    },
  });
  // The path an agent names is relative to the chat, not to the volume, so the
  // row comes from the server: the same resolution `show_file` uses.
  const [error, setError] = useState("");
  // Only the newest open may write state: a share picked while another is still
  // loading must not be replaced by the slower answer.
  const sequence = useRef(0);
  // A second share of the same file is a new show, so this follows the call
  // rather than the path.
  const openedShare = useRef<string | null>(null);

  const reveal = useCallback(
    async (file: ShownFile) => {
      const id = sequence.current + 1;
      sequence.current = id;
      setError("");
      try {
        const params = new URLSearchParams({ stat: "1", file: file.path, session: sessionId });
        const data = await fetchJson<StatResponse>(`/api/chat/workspace-files?${params}`);
        if (sequence.current !== id) return;
        files.open(data.entry, data.root);
        onTabChange("file");
      } catch (err) {
        console.error(`Failed to open the workspace file "${file.path}":`, err);
        if (sequence.current !== id) return;
        const status = (err as FetchError).status;
        setError(
          status === 404
            ? "That file is gone."
            : err instanceof Error
              ? err.message
              : "Could not open the file",
        );
        onTabChange("files");
      }
    },
    [files, onTabChange, sessionId],
  );

  useEffect(() => {
    if (!sharedFile || openedShare.current === sharedFile.id) return;
    openedShare.current = sharedFile.id;
    void reveal(sharedFile);
  }, [sharedFile, reveal]);

  const tabs: SessionPanelTab[] = [
    {
      id: "status",
      label: "Status",
      icon: <Activity className="size-3.5" />,
      content: (
        <SessionStatusTab
          turns={messages.map((message) => message.stats)}
          messages={messages}
          automations={<SessionLinksContent links={links} />}
          automationsAction={<AutomationsJobsLink />}
        />
      ),
    },
    ...(toolConfig && onToggleTool
      ? [
          {
            id: "tools",
            label: "Tools",
            icon: <Wrench className="size-3.5" />,
            content: (
              <ToolsTabContent
                categories={categories}
                config={toolConfig}
                onToggle={onToggleTool}
              />
            ),
          },
        ]
      : []),
    {
      id: "files",
      label: "Files",
      icon: <FolderTree className="size-3.5" />,
      content: (
        <div className="flex min-h-0 flex-1 flex-col">
          {error ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
              <p className="text-destructive text-xs break-words">{error}</p>
              <Button variant="secondary" size="sm" onClick={() => setError("")}>
                Browse files
              </Button>
            </div>
          ) : !fileTarget ? (
            <p className="text-muted-foreground px-3 py-3 text-xs">Loading the workspace…</p>
          ) : (
            <FileBrowser
              key={fileTarget}
              target={fileTarget}
              dense
              emptyHint="Files Saale creates and files you upload appear here."
              onOpenFile={(entry) => {
                files.open(entry);
                onTabChange("file");
              }}
            />
          )}
        </div>
      ),
    },
    ...(files.tab ? [files.tab] : []),
    ...(hasSubagents
      ? [
          {
            id: "agents",
            label: "Agents",
            icon: <Bot className="size-3.5" />,
            content: (
              <AgentsPanel
                sessionId={sessionId}
                enabled={tab === "agents"}
                canManage={Boolean(toolConfig && onToggleTool)}
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <SessionPanel
      value={tab}
      onValueChange={onTabChange}
      tabs={tabs}
      collapsed={collapsed}
      {...(onExpand ? { onExpand } : {})}
      {...(onCollapse ? { onCollapse } : {})}
    />
  );
}

/** The panel as a phone sees it: a sheet over the conversation. */
export function ChatPanelSheet({
  open,
  onOpenChange,
  ...panel
}: React.ComponentProps<typeof ChatPanel> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <SessionPanelSheet open={open} onOpenChange={onOpenChange} title="Files and automations">
      <ChatPanel {...panel} />
    </SessionPanelSheet>
  );
}
