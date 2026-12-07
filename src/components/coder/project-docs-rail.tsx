"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  MessageSquare,
  MoreVertical,
  Plus,
  Table2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GlassPanel } from "@/components/ui/glass-panel";
import { UploadProgressBar } from "@/components/ui/upload-progress";
import { FileDeleteDialog } from "@/components/files/file-delete-dialog";
import { FileMoveDialog } from "@/components/files/file-move-dialog";
import { FILE_PROMPT_COPY, FilePromptSheet } from "@/components/files/file-prompt-sheet";
import { FileManageMenuItems } from "@/components/files/file-row-menu";
import { useFolderUpload } from "@/components/files/use-folder-upload";
import { fetchJson, postJson } from "@/lib/http";
import { useFileDrop } from "@/hooks/use-file-drop";
import { useFilesChanged } from "@/hooks/use-files-changed";
import { formatRelativeDate } from "@/lib/format";
import { broadcastFilesChanged } from "@/lib/files/events";
import { dirName, relativeToRoot } from "@/lib/files/paths";
import { DOC_PARAM, docQuery, documentPath } from "@/lib/coder/doc-path";
import { createChatSession } from "@/lib/chat-session";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { cn } from "@/lib/utils";
import { NewDocumentDialog } from "./new-document-dialog";
import { useProjectChats } from "./use-project-chats";
import type { ProjectHeaderInfo } from "./use-project-header";

/** How a folder's contents are grouped, by extension. */
const GROUPS: { id: "docs" | "data" | "other"; label: string; pattern: RegExp }[] = [
  { id: "docs", label: "Documents", pattern: /\.(md|mdx|markdown|txt|pdf)$/i },
  { id: "data", label: "Data", pattern: /\.(csv|tsv|json|ya?ml)$/i },
  { id: "other", label: "Files", pattern: /$^/ },
];

/** The group a file belongs in, by its extension. */
function groupFor(entry: FileEntry): "docs" | "data" | "other" {
  const first = GROUPS[0];
  const second = GROUPS[1];
  if (first?.pattern.test(entry.name)) return "docs";
  if (second?.pattern.test(entry.name)) return "data";
  return "other";
}

/**
 * One rail row: a dense, tappable line with an icon, a name and a trailing note.
 *
 * A file row carries its menu beside the line rather than inside it, because a
 * menu in a link is a button in a button.
 */
function RailRow({
  icon,
  name,
  note,
  active,
  unread,
  onClick,
  href,
  actions,
}: {
  icon: React.ReactNode;
  name: string;
  note?: string;
  active?: boolean;
  /** Activity since the user last had this row's chat on screen. */
  unread?: boolean;
  onClick?: () => void;
  href?: string;
  actions?: React.ReactNode;
}) {
  const className = cn(
    "group flex min-h-7 w-full items-center gap-1 rounded-md transition-colors duration-150",
    active ? "bg-accent text-foreground font-medium" : "hover:bg-accent/60",
  );
  // The menu's own padding is the row's, so the two line up at the right edge.
  const lineClass = cn(
    "flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-xs",
    actions ? "pl-2" : "px-2",
  );
  const body = (
    <>
      <span className="text-muted-foreground flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {unread ? (
        <span
          role="img"
          aria-label="Unread"
          title="Unread"
          className="bg-primary inline-block size-1.5 shrink-0 rounded-full"
        />
      ) : null}
      {note ? (
        <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">{note}</span>
      ) : null}
    </>
  );

  return (
    <div className={className}>
      {href ? (
        <Link href={href} className={lineClass}>
          {body}
        </Link>
      ) : (
        <button type="button" onClick={onClick} className={lineClass}>
          {body}
        </button>
      )}
      {actions}
    </div>
  );
}

/** A group's heading, with the one action that belongs to that group. */
function GroupHeading({
  label,
  count,
  action,
}: {
  label: string;
  count?: number;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex items-center gap-1.5 px-2 pt-3 pb-1">
      <span className="console-label text-muted-foreground">{label}</span>
      {count !== undefined ? (
        <span className="text-muted-foreground text-[10px] tabular-nums">{count}</span>
      ) : null}
      <div className="flex-1" />
      {action ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A documents project's folder and chats, as one rail.
 *
 * It is the whole sidebar of a documents project: the project page reads a
 * document beside it, a chat keeps it while the chat runs. Picking a document
 * puts it in the URL, so whichever page is open decides where it shows.
 */
export function ProjectDocsRail({
  project,
  activeDoc,
  className,
}: {
  project: ProjectHeaderInfo;
  /** The document the URL carries, highlighted in the list. */
  activeDoc: string | null;
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [dir, setDir] = useState(() => (activeDoc ? dirName(activeDoc) : project.repoPath));
  const [listing, setListing] = useState<FileListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [creating, setCreating] = useState(false);
  // One entry at a time: what a row's menu hands to the dialog that answers it.
  const [renaming, setRenaming] = useState<FileEntry | null>(null);
  const [moving, setMoving] = useState<FileEntry | null>(null);
  const [deleting, setDeleting] = useState<FileEntry[]>([]);

  // A document opened from elsewhere puts the rail back on its folder.
  useEffect(() => {
    setDir(activeDoc ? dirName(activeDoc) : project.repoPath);
  }, [activeDoc, project.repoPath]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchJson<FileListing>(`/api/files/list?target=user&path=${encodeURIComponent(dir)}`)
      .then((body) => {
        if (!cancelled) setListing(body);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to list ${dir}:`, err);
        setError(err instanceof Error ? err.message : "Could not read this folder.");
      });
    return () => {
      cancelled = true;
    };
  }, [dir, reloadKey]);

  // The folder the project shares is the one its chats write, so the rail reads
  // again as soon as a write lands: a document the agent makes shows up while
  // the turn is still running.
  const reread = useCallback(() => setReloadKey((key) => key + 1), []);
  useFilesChanged(reread, { poll: false });

  const { upload, uploadProgress } = useFolderUpload({ target: "user", dir });
  // The chats under the folder: a chat started here, a title the server gave a
  // new one, a rename in the chat beside the rail all land without a reload.
  const chats = useProjectChats(project.id, project.chats);
  const { isDragging, dropZoneProps } = useFileDrop((files) => void upload(files));

  const entries = useMemo(
    () => (listing?.entries ?? []).filter((entry) => !entry.name.startsWith(".")),
    [listing],
  );
  const directories = entries.filter((entry) => entry.kind === "directory");
  const groups = GROUPS.map((group) => ({
    ...group,
    entries: entries.filter((entry) => entry.kind === "file" && groupFor(entry) === group.id),
  })).filter((group) => group.entries.length > 0);

  const root = listing?.target.root ?? "";
  /** A row's path is absolute; the query string holds it workspace-relative. */
  const workspaceRelative = (path: string) => relativeToRoot(root, path) ?? path;
  const atRoot = dir === project.repoPath;
  /** The folders between the project and here, for the breadcrumb. */
  const crumbs = atRoot
    ? []
    : dir.slice(project.repoPath.length).replace(/^\//, "").split("/").filter(Boolean);

  /** Show a document on the page the user is on: the reader, or a chat's panel. */
  const open = (path: string) => {
    const params = new URLSearchParams({ [DOC_PARAM]: path });
    router.push(`${pathname}?${params.toString()}`);
  };

  /** Whether the reader is showing `path`, so a rename or a delete can follow it. */
  const isOpen = (path: string) =>
    Boolean(root) && activeDoc !== null && documentPath(root, activeDoc) === path;

  /** Keep the open document's URL on the file after it was renamed or moved. */
  const follow = (from: string, to: string) => {
    if (!isOpen(from)) return;
    const params = new URLSearchParams({ [DOC_PARAM]: workspaceRelative(to) });
    router.replace(`${pathname}?${params.toString()}`);
  };

  /** A file that is gone takes its document with it, rather than a broken reader. */
  const forget = (path: string) => {
    if (isOpen(path)) router.replace(pathname);
  };

  const capabilities = listing?.target.capabilities;
  const canManage = capabilities?.rename === true || capabilities?.remove === true;

  const renameEntry = async (entry: FileEntry, name: string): Promise<boolean> => {
    try {
      const body = await postJson<{ path: string }>("/api/files/rename?target=user", {
        path: entry.path,
        name,
      });
      broadcastFilesChanged();
      follow(entry.path, body.path);
      return true;
    } catch (err) {
      console.error(`Failed to rename ${entry.path}:`, err);
      toast.error(err instanceof Error ? err.message : "Could not rename that.");
      return false;
    }
  };

  const removeEntries = async (rows: FileEntry[]): Promise<boolean> => {
    try {
      for (const row of rows) {
        await postJson("/api/files/delete?target=user", { path: row.path });
      }
      broadcastFilesChanged();
      for (const row of rows) forget(row.path);
      return true;
    } catch (err) {
      console.error(`Failed to delete ${rows.map((row) => row.path).join(", ")}:`, err);
      toast.error(err instanceof Error ? err.message : "Could not delete that.");
      return false;
    }
  };

  /** A file row's menu, for the entries the workspace lets it manage. */
  const rowActions = (entry: FileEntry) =>
    canManage ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={(triggerProps) => (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              aria-label={`Actions for ${entry.name}`}
              {...triggerProps}
            >
              <MoreVertical className="h-3.5 w-3.5" />
            </Button>
          )}
        />
        <DropdownMenuContent align="end" className="min-w-40">
          <FileManageMenuItems
            entry={entry}
            actions={{
              rename: setRenaming,
              move: setMoving,
              remove: (row) => setDeleting([row]),
              canRename: capabilities?.rename === true,
              canRemove: capabilities?.remove === true,
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  /** A chat's page, with the document that is open going into its panel. */
  const chatHref = (chatId: string) =>
    `/dashboard/coder/${project.id}/${chatId}${docQuery(activeDoc)}`;

  const startChat = async () => {
    try {
      const chat = await createChatSession({ projectId: project.id });
      router.push(chatHref(chat.id));
    } catch (err) {
      console.error(`Failed to start a chat in ${project.name}:`, err);
    }
  };

  return (
    <div
      data-slot="docs-drop-zone"
      className={cn("relative flex min-h-0", className)}
      {...dropZoneProps}
    >
      <GlassPanel className="flex min-h-0 w-full flex-col overflow-hidden">
        <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-2 py-2">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="All projects"
            onClick={() => router.push("/dashboard/coder")}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium">{project.name}</p>
            <p className="text-muted-foreground truncate font-mono text-[10px]">
              {project.repoPath}
            </p>
          </div>
        </div>

        {/* Where in the folder tree the list is showing, and the way back up. */}
        {!atRoot && (
          <nav
            aria-label="Folder"
            className="border-border/30 flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setDir(project.repoPath)}
              className="text-muted-foreground hover:text-foreground rounded px-1 transition-colors"
            >
              {project.name}
            </button>
            {crumbs.map((crumb, index) => {
              const path = `${project.repoPath}/${crumbs.slice(0, index + 1).join("/")}`;
              const last = index === crumbs.length - 1;
              return (
                <span key={path} className="flex items-center gap-1">
                  <ChevronRight className="text-muted-foreground/60 h-3 w-3" />
                  <button
                    type="button"
                    onClick={() => setDir(path)}
                    aria-current={last ? "page" : undefined}
                    className={cn(
                      "rounded px-1 transition-colors",
                      last ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {crumb}
                  </button>
                </span>
              );
            })}
          </nav>
        )}

        {uploadProgress && (
          <div className="border-border/30 shrink-0 border-b px-2 py-2">
            <UploadProgressBar progress={uploadProgress} />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {error && <p className="text-destructive px-2 py-2 text-xs break-words">{error}</p>}

          {directories.length > 0 && (
            <>
              <GroupHeading label="Folders" count={directories.length} />
              {directories.map((entry) => (
                <RailRow
                  key={entry.path}
                  icon={<Folder className="h-3.5 w-3.5" />}
                  name={entry.name}
                  onClick={() => setDir(workspaceRelative(entry.path))}
                  actions={rowActions(entry)}
                />
              ))}
            </>
          )}

          {groups.map((group) => (
            <div key={group.id}>
              <GroupHeading
                label={group.label}
                count={group.entries.length}
                {...(group.id === "docs"
                  ? { action: { label: "New document", onClick: () => setCreating(true) } }
                  : {})}
              />
              {group.entries.map((entry) => (
                <RailRow
                  key={entry.path}
                  icon={
                    group.id === "data" ? (
                      <Table2 className="h-3.5 w-3.5" />
                    ) : (
                      <FileText className="h-3.5 w-3.5" />
                    )
                  }
                  name={entry.name}
                  note={formatRelativeDate(new Date(entry.modified))}
                  active={activeDoc !== null && entry.path === documentPath(root, activeDoc)}
                  onClick={() => open(workspaceRelative(entry.path))}
                  actions={rowActions(entry)}
                />
              ))}
            </div>
          ))}

          {!error && listing && entries.length === 0 && (
            <div className="flex flex-col items-start gap-2 px-2 py-3">
              <p className="text-muted-foreground text-xs">This folder is empty.</p>
              <Button variant="outline" size="xs" onClick={() => setCreating(true)}>
                <Plus className="h-3 w-3" />
                New document
              </Button>
            </div>
          )}

          <GroupHeading
            label="Chats"
            count={chats.length}
            action={{ label: "New chat", onClick: () => void startChat() }}
          />
          {chats.map((chat) => (
            <RailRow
              key={chat.id}
              icon={<MessageSquare className="h-3.5 w-3.5" />}
              name={chat.title || "New chat"}
              note={formatRelativeDate(new Date(chat.lastActivityAt))}
              unread={chat.unread}
              href={chatHref(chat.id)}
            />
          ))}
          {chats.length === 0 && (
            <p className="text-muted-foreground px-2 py-2 text-xs">
              No chats yet. One reads and writes this folder.
            </p>
          )}
        </div>
      </GlassPanel>

      {isDragging && (
        <div className="bg-background/70 pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="border-border bg-popover rounded-md border px-4 py-2 text-sm shadow-sm">
            Drop files to upload
          </p>
        </div>
      )}

      <NewDocumentDialog open={creating} onOpenChange={setCreating} dir={dir} onCreated={open} />

      <FilePromptSheet
        open={renaming !== null}
        onOpenChange={(next) => !next && setRenaming(null)}
        {...FILE_PROMPT_COPY.rename}
        initialValue={renaming?.name ?? ""}
        onSubmit={(name) => (renaming ? renameEntry(renaming, name) : Promise.resolve(false))}
      />

      <FileMoveDialog
        open={moving !== null}
        entry={moving}
        target="user"
        root={root ? `${root}/${project.repoPath}` : ""}
        onOpenChange={(next) => !next && setMoving(null)}
        onMoved={(to) => moving && follow(moving.path, to)}
      />

      <FileDeleteDialog
        entries={deleting}
        onOpenChange={(next) => !next && setDeleting([])}
        onConfirm={removeEntries}
      />
    </div>
  );
}
