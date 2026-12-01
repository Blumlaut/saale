"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  FileText,
  Folder,
  MessageSquare,
  Plus,
  Table2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Input } from "@/components/ui/input";
import { FileView } from "@/components/files/file-view";
import { UploadProgressBar } from "@/components/ui/upload-progress";
import { useFolderUpload } from "@/components/files/use-folder-upload";
import { fetchJson } from "@/lib/http";
import { useFileDrop } from "@/hooks/use-file-drop";
import { useFilesChanged } from "@/hooks/use-files-changed";
import { formatRelativeDate } from "@/lib/format";
import { dirName, relativeToRoot } from "@/lib/files/paths";
import { DOC_PARAM, docQuery, documentPath } from "@/lib/coder/doc-path";
import { createChatSession, startChatSession } from "@/lib/chat-session";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { cn, formatFileSize } from "@/lib/utils";
import { NewDocumentDialog } from "./new-document-dialog";
import type { ProjectHeaderInfo } from "./project-page";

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

/** One rail row: a dense, tappable line with an icon, a name and a trailing note. */
function RailRow({
  icon,
  name,
  note,
  active,
  onClick,
  href,
}: {
  icon: React.ReactNode;
  name: string;
  note?: string;
  active?: boolean;
  onClick?: () => void;
  href?: string;
}) {
  const className = cn(
    "group flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors duration-150",
    active ? "bg-accent text-foreground font-medium" : "hover:bg-accent/60",
  );
  const body = (
    <>
      <span className="text-muted-foreground flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {note ? (
        <span className="text-muted-foreground shrink-0 text-[10px] tabular-nums">{note}</span>
      ) : null}
    </>
  );

  if (href) {
    return (
      <Link href={href} className={className}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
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
 * A documents project: its folder on one side, the open document on the other.
 *
 * The open file lives in the query string, so a document has a URL to open,
 * reload and share. Moving through folders is a breadcrumb rather than rows that
 * replace the list under the pointer: what the user is looking at stays where
 * they left it.
 */
export function ProjectDocuments({ project }: { project: ProjectHeaderInfo }) {
  const router = useRouter();
  const params = useSearchParams();
  const doc = params.get(DOC_PARAM);
  const [dir, setDir] = useState(() => (doc ? dirName(doc) : project.repoPath));
  const [listing, setListing] = useState<FileListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);

  // A document opened from elsewhere puts the rail back on its folder.
  useEffect(() => {
    setDir(doc ? dirName(doc) : project.repoPath);
  }, [doc, project.repoPath]);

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
  // again once a turn ends.
  const reread = useCallback(() => setReloadKey((key) => key + 1), []);
  useFilesChanged(reread, { poll: false });

  // Files land in the folder the user is looking at, whichever pane they are
  // dropped on.
  const { upload, uploadProgress } = useFolderUpload({ target: "user", dir, onUploaded: reread });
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

  const opened = doc
    ? (entries.find((entry) => entry.path === documentPath(root, doc)) ?? null)
    : null;
  const missing = doc !== null && listing !== null && opened === null;
  const atRoot = dir === project.repoPath;
  /** The folders between the project and here, for the breadcrumb. */
  const crumbs = atRoot
    ? []
    : dir.slice(project.repoPath.length).replace(/^\//, "").split("/").filter(Boolean);

  const open = (path: string) => {
    router.push(`?${DOC_PARAM}=${encodeURIComponent(path)}`);
  };

  /** A chat's page, with the document that is open going into its panel. */
  const chatHref = (chatId: string) => `/dashboard/coder/${project.id}/${chatId}${docQuery(doc)}`;

  /** Start an empty chat, so the document in front of the user comes with it. */
  const startChat = async () => {
    try {
      const chat = await createChatSession({ projectId: project.id });
      router.push(chatHref(chat.id));
    } catch (err) {
      console.error(`Failed to start a chat in ${project.name}:`, err);
    }
  };

  const send = async () => {
    const text = ask.trim();
    if (!text || asking) return;
    setAsking(true);
    try {
      const chat = await startChatSession({
        projectId: project.id,
        message: doc ? `About ${doc}: ${text}` : text,
      });
      setAsk("");
      router.push(chatHref(chat.id));
    } catch (err) {
      console.error(`Failed to ask about ${project.name}:`, err);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div
      data-slot="docs-drop-zone"
      className="relative flex min-h-0 flex-1 gap-3 overflow-hidden"
      {...dropZoneProps}
    >
      <div
        className={cn(
          "min-h-0 md:w-[268px] md:shrink-0",
          doc ? "hidden md:flex" : "flex flex-1 md:flex-none",
        )}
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
                    active={doc !== null && entry.path === documentPath(root, doc)}
                    onClick={() => open(workspaceRelative(entry.path))}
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
              count={project.chats.length}
              action={{ label: "New chat", onClick: () => void startChat() }}
            />
            {project.chats.map((chat) => (
              <RailRow
                key={chat.id}
                icon={<MessageSquare className="h-3.5 w-3.5" />}
                name={chat.title || "New chat"}
                note={formatRelativeDate(chat.lastActivityAt)}
                href={chatHref(chat.id)}
              />
            ))}
            {project.chats.length === 0 && (
              <p className="text-muted-foreground px-2 py-2 text-xs">
                No chats yet. One reads and writes this folder.
              </p>
            )}
          </div>
        </GlassPanel>
      </div>

      <div className={cn("min-h-0 min-w-0 flex-1", doc ? "flex" : "hidden md:flex")}>
        <GlassPanel className="flex min-h-0 w-full flex-col overflow-hidden">
          {doc ? (
            <>
              <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="md:hidden"
                  aria-label="Back to the files"
                  onClick={() => router.push(`/dashboard/coder/${project.id}`)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">{opened?.name ?? doc}</p>
                  <p className="text-muted-foreground truncate text-[10.5px]">
                    {opened
                      ? `${dirName(doc)} · ${formatRelativeDate(new Date(opened.modified))} · ${formatFileSize(opened.size)}`
                      : dirName(doc)}
                  </p>
                </div>
              </div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
                {opened ? (
                  <FileView target="user" entry={opened} initialView="preview" />
                ) : missing ? (
                  <p className="text-muted-foreground p-2 text-xs">
                    This file is not in the project folder any more.
                  </p>
                ) : (
                  <p className="text-muted-foreground p-2 text-xs">Reading the file…</p>
                )}
              </div>
              <div className="border-border/30 flex shrink-0 items-center gap-2 border-t px-3 py-2">
                <Input
                  value={ask}
                  onChange={(event) => setAsk(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void send();
                  }}
                  placeholder="Ask about this document"
                  className="h-8 text-xs"
                  aria-label="Ask about this document"
                />
                <Button
                  size="icon-sm"
                  aria-label="Start a chat about this document"
                  disabled={asking || !ask.trim()}
                  onClick={() => void send()}
                >
                  <ArrowUpRight className="h-4 w-4" />
                </Button>
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
              <FileIcon className="text-muted-foreground h-7 w-7" />
              <p className="text-sm font-medium">No document open</p>
              <p className="text-muted-foreground max-w-sm text-sm">
                Pick one on the left. Charts and tables render in place, and a chat can rewrite the
                file while it is open.
              </p>
              <p className="text-muted-foreground max-w-sm text-sm">
                Drop files here to upload them into this folder.
              </p>
              <p className="text-muted-foreground mt-2 font-mono text-[10px]">{project.repoPath}</p>
            </div>
          )}
        </GlassPanel>
      </div>

      {isDragging && (
        <div className="bg-background/70 pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="border-border bg-popover rounded-md border px-4 py-2 text-sm shadow-sm">
            Drop files to upload
          </p>
        </div>
      )}

      <NewDocumentDialog
        open={creating}
        onOpenChange={setCreating}
        dir={dir}
        onCreated={(path) => {
          setReloadKey((key) => key + 1);
          open(path);
        }}
      />
    </div>
  );
}
