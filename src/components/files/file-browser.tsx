"use client";

import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import {
  ChevronRight,
  Download,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  Loader2,
  ListChecks,
  Menu,
  MoreVertical,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { GlassPanel } from "@/components/ui/glass-panel";
import { HeightReveal } from "@/components/shared/height-reveal";
import { SkeletonRows } from "@/components/ui/skeleton";
import { UploadProgressBar } from "@/components/ui/upload-progress";
import { FileDeleteDialog } from "./file-delete-dialog";
import { FileMoveDialog } from "./file-move-dialog";
import { FileRowMenuItems, type FileRowActions } from "./file-row-menu";
import { FILE_PROMPT_COPY, FilePromptSheet } from "./file-prompt-sheet";
import { useFileBrowser } from "./use-file-browser";
import { useFilesChanged } from "@/hooks/use-files-changed";
import { downloadFile } from "@/lib/download";
import { FULL_CAPABILITIES, type FileEntry } from "@/lib/files/types";
import { formatRelativeDate } from "@/lib/format";
import { cn, formatFileSize, ROW_ACTION } from "@/lib/utils";

export interface FileBrowserProps {
  /** Workspace token the API understands: `user`. */
  target: string;
  /** Directory to open at, relative to the workspace root (a worktree). */
  rootPath?: string;
  /** Rendered first in the toolbar. e.g. a back link to the room. */
  leading?: ReactNode;
  /** Rendered with the toolbar's actions, before refresh and upload. */
  actions?: ReactNode;
  /** What to say when the workspace is empty. */
  emptyHint?: ReactNode;
  /**
   * Tight rows, for a component dropped into a side panel: the panel's gutter
   * and the browser's own add up otherwise, and the list reads as a page.
   */
  dense?: boolean;
  /**
   * Show a file through the host. The coder panel opens it as a tab, so the
   * editor gets the width the user gave the panel.
   */
  onOpenFile: (entry: FileEntry) => void;
}

type PromptState = { mode: "folder" } | { mode: "file" } | { mode: "rename"; entry: FileEntry };

/** Icon for a row, by kind and then by extension. */
function iconFor(entry: FileEntry) {
  if (entry.kind === "directory") return Folder;
  const name = entry.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/.test(name)) return FileImage;
  if (/\.(zip|gz|tgz|tar|bz2|xz|7z|rar)$/.test(name)) return FileArchive;
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|c|h|cpp|sh|sql|json|ya?ml|toml)$/.test(name)) {
    return FileCode;
  }
  if (/\.(md|txt|log|csv|ini|conf|env)$/.test(name)) return FileText;
  return FileIcon;
}

/**
 * Browse, download and manage a workspace as a nested tree.
 *
 * Folders expand in place, the way an editor's explorer does, and a folder's
 * contents read when it is first opened. The component knows nothing about
 * what it is browsing: it is handed a target token and the server answers
 * with a label, a root and the capabilities that apply.
 */
export function FileBrowser({
  target,
  rootPath,
  leading,
  actions,
  emptyHint,
  dense,
  onOpenFile,
}: FileBrowserProps) {
  const browser = useFileBrowser({ target, ...(rootPath ? { startPath: rootPath } : {}) });
  // A file an agent wrote — or one another surface created — shows up without
  // the user refreshing the folder.
  useFilesChanged(browser.refresh, { poll: false });
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [deleting, setDeleting] = useState<FileEntry[]>([]);
  const [moving, setMoving] = useState<FileEntry | null>(null);
  const [dragging, setDragging] = useState(false);

  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  const listing = browser.root;
  const capabilities = browser.target?.capabilities ?? FULL_CAPABILITIES;
  const entries = listing?.entries ?? [];
  const single = browser.selectedEntries.length === 1 ? browser.selectedEntries[0] : undefined;
  const rootError =
    (browser.home ? browser.folders[browser.home]?.error : "") ||
    (listing ? "" : (Object.values(browser.folders).find((folder) => folder.error)?.error ?? ""));

  const truncated = useMemo(() => {
    for (const folder of Object.values(browser.folders)) {
      if (folder.listing?.truncated) return folder.listing;
    }
    return null;
  }, [browser.folders]);

  const rowActions = useCallback(
    (entry: FileEntry): FileRowActions => ({
      openFile: onOpenFile,
      download: (targetEntry) =>
        void downloadFile(
          targetEntry.kind === "file"
            ? browser.downloadUrl(targetEntry)
            : browser.zipUrlFor([targetEntry]),
        ),
      rename: (targetEntry) => setPrompt({ mode: "rename", entry: targetEntry }),
      move: (targetEntry) => setMoving(targetEntry),
      remove: (targetEntry) => setDeleting([targetEntry]),
      toggleSelect: (targetEntry) => browser.toggle(targetEntry),
      selected: browser.selected.has(entry.path),
      canRename: capabilities.rename,
      canRemove: capabilities.remove,
    }),
    [onOpenFile, browser, capabilities.rename, capabilities.remove],
  );

  const openEntry = useCallback(
    (entry: FileEntry) => {
      if (entry.kind === "directory") browser.toggleFolder(entry);
      else onOpenFile(entry);
    },
    [browser, onOpenFile],
  );

  const downloadSelection = useCallback(() => {
    if (single?.kind === "file") void downloadFile(browser.downloadUrl(single));
    else void downloadFile(browser.zipUrl());
  }, [browser, single]);

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (!capabilities.upload) return;
      void browser.upload(Array.from(event.dataTransfer?.files ?? []));
    },
    [browser, capabilities.upload],
  );

  const renderRow = (
    entry: FileEntry,
    depth: number,
    ancestors: readonly string[] = [],
  ): ReactNode => {
    // A listing that names an ancestor again would recurse forever.
    if (ancestors.includes(entry.path)) return null;
    const Icon = iconFor(entry);
    const isDir = entry.kind === "directory";
    const expanded = browser.expanded.has(entry.path);
    const folder = isDir ? browser.folders[entry.path] : undefined;
    const selected = browser.selected.has(entry.path);
    const menuActions = rowActions(entry);

    const row = (
      <ContextMenu>
        <ContextMenuTrigger
          className={cn(
            "group hover:bg-accent/60 flex items-center transition-colors",
            "gap-2 py-1.5",
            selected && "bg-accent/70",
          )}
          style={{ paddingLeft: 12 + depth * 16 }}
        >
          <Checkbox
            checked={selected}
            aria-label={`Select ${entry.name}`}
            className={cn("shrink-0", ROW_ACTION)}
            onCheckedChange={() => browser.toggle(entry)}
          />
          {isDir ? (
            <button
              type="button"
              aria-label={expanded ? `Collapse ${entry.name}` : `Expand ${entry.name}`}
              aria-expanded={expanded}
              onClick={() => browser.toggleFolder(entry)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <ChevronRight
                className={cn(
                  "text-muted-foreground h-3.5 w-3.5 shrink-0 transition-transform",
                  expanded && "rotate-90",
                )}
                aria-hidden
              />
              <Icon className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{entry.name}</span>
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={(event) => {
                // Modifier-clicks select instead of opening, the way a file
                // list is expected to behave.
                if (event.shiftKey || event.metaKey || event.ctrlKey) {
                  browser.toggle(entry, { range: event.shiftKey });
                  return;
                }
                openEntry(entry);
              }}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <span className="w-3.5 shrink-0" aria-hidden />
              <Icon className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{entry.name}</span>
              </span>
            </button>
          )}

          <span
            className={cn(
              "text-muted-foreground hidden shrink-0 @min-[480px]:block",
              "text-[11px]",
            )}
          >
            {entry.kind === "file" ? formatFileSize(entry.size) : ""}
          </span>
          <span
            className={cn(
              "text-muted-foreground hidden shrink-0 @min-[640px]:block",
              "text-[11px]",
            )}
          >
            {formatRelativeDate(new Date(entry.modified).toISOString())}
          </span>

          <DropdownMenu>
            <DropdownMenuTrigger
              render={(triggerProps) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="h-6 w-6 shrink-0"
                  aria-label={`Actions for ${entry.name}`}
                  {...triggerProps}
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              )}
            />
            <DropdownMenuContent align="end">
              <FileRowMenuItems entry={entry} actions={menuActions} />
            </DropdownMenuContent>
          </DropdownMenu>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <FileRowMenuItems entry={entry} actions={menuActions} />
        </ContextMenuContent>
      </ContextMenu>
    );

    if (!isDir) return <div key={entry.path}>{row}</div>;

    return (
      <div key={entry.path}>
        {row}
        <HeightReveal open={expanded}>
          {folder?.loading ? (
            <div
              className="text-muted-foreground flex items-center gap-2 py-1 text-xs"
              style={{ paddingLeft: 32 + depth * 16 }}
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Loading…
            </div>
          ) : folder?.error ? (
            <div
              className="flex items-center gap-2 py-1 text-xs"
              style={{ paddingLeft: 32 + depth * 16 }}
            >
              <span className="text-destructive">{folder.error}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => browser.retry(entry.path)}
              >
                Try again
              </Button>
            </div>
          ) : (
            (folder?.listing?.entries ?? []).map((child) =>
              renderRow(child, depth + 1, [...ancestors, entry.path]),
            )
          )}
        </HeightReveal>
      </div>
    );
  };

  return (
    <GlassPanel
      data-slot="file-browser"
      className="@container relative flex h-full flex-col overflow-hidden border-0"
      onDragEnter={(event: DragEvent<HTMLDivElement>) => {
        if (!capabilities.upload) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        if (capabilities.upload) event.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={onDrop}
    >
      {/* Toolbar. workspace context left, actions right, icon-only on phones */}
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 border-b px-2 py-2",
          dense ? "@min-[480px]:px-2 @min-[480px]:py-1.5" : "@min-[480px]:px-4",
        )}
      >
        {leading}

        <span
          className="text-muted-foreground min-w-0 flex-1 truncate text-xs"
          aria-label={browser.target ? `${browser.target.label}, root` : "Workspace"}
        >
          {browser.target?.label ?? "Files"}
        </span>

        <div className="flex shrink-0 items-center gap-1">
          {actions}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh"
            onClick={browser.refresh}
          >
            <RefreshCw className={cn("h-4 w-4", browser.refreshing && "animate-spin")} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={(triggerProps) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="More actions"
                  {...triggerProps}
                >
                  <Menu className="h-4 w-4" />
                </Button>
              )}
            />
            <DropdownMenuContent align="end" className="w-52">
              {capabilities.createFile && (
                <DropdownMenuItem onClick={() => setPrompt({ mode: "file" })}>
                  <FilePlus className="h-3.5 w-3.5" />
                  New file
                </DropdownMenuItem>
              )}
              {capabilities.createDirectory && (
                <DropdownMenuItem onClick={() => setPrompt({ mode: "folder" })}>
                  <FolderPlus className="h-3.5 w-3.5" />
                  New folder
                </DropdownMenuItem>
              )}
              {browser.visibleEntries.length > 0 && (
                <DropdownMenuItem onClick={browser.selectAll}>
                  <ListChecks className="h-3.5 w-3.5" />
                  Select all
                </DropdownMenuItem>
              )}
              {browser.visibleEntries.length > 0 ||
              capabilities.createDirectory ||
              capabilities.createFile ? (
                <DropdownMenuSeparator />
              ) : null}
              <DropdownMenuCheckboxItem
                checked={!browser.hideDotfiles}
                onCheckedChange={() => browser.setHideDotfiles(!browser.hideDotfiles)}
              >
                Show hidden files
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {capabilities.upload && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 shrink-0 gap-1.5 px-2 text-xs"
              aria-label="Upload files"
              onClick={() => fileInput.current?.click()}
            >
              <Upload className="h-4 w-4" />
              <span className="hidden @min-[520px]:inline">Upload files</span>
            </Button>
          )}
        </div>
      </div>

      {/* Selection actions. only while something is selected */}
      {browser.selected.size > 0 && (
        <div
          className={cn(
            "flex shrink-0 flex-wrap items-center gap-2 border-b py-2",
            dense ? "px-2" : "px-4 @min-[480px]:px-6",
          )}
        >
          <span className="console-label">{browser.selected.size} selected</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={browser.clearSelection}
          >
            Clear
          </Button>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" className="h-8 gap-1.5" onClick={downloadSelection}>
              <Download className="h-4 w-4" />
              <span className="hidden @min-[480px]:inline">
                {single?.kind === "file" ? "Download" : "Download zip"}
              </span>
            </Button>
            {capabilities.remove && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => setDeleting(browser.selectedEntries)}
              >
                <Trash2 className="h-4 w-4" />
                <span className="hidden @min-[480px]:inline">Delete</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Bytes on their way in. Sits above the list so it stays visible while the folder scrolls. */}
      {browser.uploadProgress && (
        <div className={cn("shrink-0 border-b py-2", dense ? "px-2" : "px-4 @min-[480px]:px-6")}>
          <UploadProgressBar progress={browser.uploadProgress} />
        </div>
      )}

      {/* The tree scrolls here. the only scroll region */}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          browser.refreshing && "pointer-events-none opacity-60 transition-opacity",
        )}
      >
        {browser.loading && !listing ? (
          <SkeletonRows
            label="Reading the workspace"
            rows={dense ? 6 : 7}
            lines={1}
            trailing
            className={dense ? "p-1" : "p-2"}
            rowClassName="px-3 py-1.5"
          />
        ) : rootError && !listing ? (
          <div
            className={cn(
              "flex flex-col items-center justify-center gap-2 text-center",
              dense ? "px-2 py-6" : "px-4 py-12",
            )}
          >
            <p className="text-destructive text-sm">{rootError}</p>
            <Button type="button" size="sm" variant="secondary" onClick={browser.refresh}>
              Try again
            </Button>
          </div>
        ) : listing && entries.length === 0 ? (
          <div
            className={cn(
              "flex flex-col items-center justify-center gap-2 text-center",
              dense ? "px-2 py-8" : "px-4 py-14",
            )}
          >
            <Folder className="text-muted-foreground h-5 w-5" />
            <p className="text-muted-foreground text-sm">Nothing here yet.</p>
            {emptyHint && <p className="text-muted-foreground max-w-sm text-xs">{emptyHint}</p>}
          </div>
        ) : (
          entries.map((entry) => renderRow(entry, 0))
        )}
      </div>

      {truncated && (
        <p
          className={cn(
            "text-muted-foreground shrink-0 border-t py-2 text-xs",
            dense ? "px-2" : "px-4 @min-[480px]:px-6",
          )}
        >
          Showing the first {truncated.entries.length} entries of this folder.
        </p>
      )}

      {/* Drop target hint */}
      {dragging && (
        <div className="bg-background/70 pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="border-border bg-popover rounded-md border px-4 py-2 text-sm shadow-sm">
            Drop files to upload
          </p>
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void browser.upload(files);
        }}
      />

      <FilePromptSheet
        open={prompt !== null}
        onOpenChange={(open) => !open && setPrompt(null)}
        {...FILE_PROMPT_COPY[prompt?.mode ?? "folder"]}
        initialValue={prompt?.mode === "rename" ? prompt.entry.name : ""}
        onSubmit={(value) =>
          prompt?.mode === "rename"
            ? browser.rename(prompt.entry, value)
            : prompt?.mode === "file"
              ? browser.createFile(value)
              : browser.createFolder(value)
        }
      />

      <FileMoveDialog
        open={moving !== null}
        entry={moving}
        target={target}
        root={browser.home}
        onOpenChange={(open) => !open && setMoving(null)}
      />

      <FileDeleteDialog
        entries={deleting}
        onOpenChange={(open) => !open && setDeleting([])}
        onConfirm={browser.remove}
      />
    </GlassPanel>
  );
}
