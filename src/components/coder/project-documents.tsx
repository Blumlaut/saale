"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  ChevronLeft,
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
import { Separator } from "@/components/ui/separator";
import { FileView } from "@/components/files/file-view";
import { fetchJson } from "@/lib/http";
import { formatRelativeDate } from "@/lib/format";
import { startChatSession } from "@/lib/chat-session";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { cn } from "@/lib/utils";
import type { ProjectHeaderInfo } from "./project-page";

/**
 * The open file's path, relative to the workspace root, in the query string.
 *
 * It is the path a chat would type and a file row shows, so the URL stays
 * readable and carries nothing about where the workspace sits on disk.
 */
const DOC_PARAM = "doc";

const GROUP_OF: { id: "docs" | "data" | "other"; label: string; pattern: RegExp }[] = [
  { id: "docs", label: "Documents", pattern: /\.(md|mdx|markdown|txt|pdf)$/i },
  { id: "data", label: "Data", pattern: /\.(csv|tsv|json|ya?ml)$/i },
  { id: "other", label: "Files", pattern: /$^/ },
];

/** A file's size, in the unit that fits it. */
function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The directory a path sits in. */
function parentOf(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut > 0 ? path.slice(0, cut) : path;
}

/** The group a file belongs in, by its extension. */
function groupFor(entry: FileEntry): "docs" | "data" | "other" {
  const first = GROUP_OF[0];
  const second = GROUP_OF[1];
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
    "group flex min-h-7 items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors duration-150",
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
    <button type="button" onClick={onClick} className={cn(className, "w-full text-left")}>
      {body}
    </button>
  );
}

/**
 * A documents project: its files on one side, the open one on the other.
 *
 * The file that is open lives in the query string, so a document has a URL to
 * open, reload and share, and the browser's back button returns to the last
 * one. Everything a chat can do with the folder — read it, edit it, ask about
 * it — is the same folder.
 */
export function ProjectDocuments({
  project,
  onNewChat,
}: {
  project: ProjectHeaderInfo;
  onNewChat: () => void;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const doc = params.get(DOC_PARAM);
  const [dir, setDir] = useState(() => (doc ? parentOf(doc) : project.repoPath));
  const [listing, setListing] = useState<FileListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);

  // A document opened from elsewhere puts the rail back on its folder.
  useEffect(() => {
    setDir(doc ? parentOf(doc) : project.repoPath);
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
  }, [dir]);

  const entries = useMemo(
    () =>
      (listing?.entries ?? []).filter(
        (entry) => !entry.name.startsWith(".") || entry.kind === "directory",
      ),
    [listing],
  );
  const directories = entries.filter((entry) => entry.kind === "directory");
  const groups = GROUP_OF.map((group) => ({
    ...group,
    entries: entries.filter((entry) => entry.kind === "file" && groupFor(entry) === group.id),
  })).filter((group) => group.entries.length > 0);

  const root = listing?.target.root ?? "";
  /** A row's path is absolute; the query string holds it workspace-relative. */
  const absolute = (path: string) => (path.startsWith("/") ? path : `${root}/${path}`);
  const workspaceRelative = (path: string) =>
    root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;

  const opened = doc ? (entries.find((entry) => entry.path === absolute(doc)) ?? null) : null;
  const missing = doc !== null && listing !== null && opened === null;
  const atRoot = dir === project.repoPath;

  const open = (entry: FileEntry) => {
    router.push(`?${DOC_PARAM}=${encodeURIComponent(workspaceRelative(entry.path))}`);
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
      router.push(`/dashboard/coder/${project.id}/${chat.id}`);
    } catch (err) {
      console.error(`Failed to ask about ${project.name}:`, err);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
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
            <Button variant="ghost" size="icon-xs" aria-label="New chat" onClick={onNewChat}>
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1">
            {error && <p className="text-destructive px-2 py-2 text-xs break-words">{error}</p>}

            {!atRoot && (
              <RailRow
                icon={<Folder className="h-3.5 w-3.5" />}
                name=".."
                onClick={() => setDir(parentOf(dir))}
              />
            )}

            {directories.map((entry) => (
              <RailRow
                key={entry.path}
                icon={<Folder className="h-3.5 w-3.5" />}
                name={entry.name}
                onClick={() => setDir(workspaceRelative(entry.path))}
              />
            ))}

            {groups.map((group) => (
              <div key={group.id}>
                <p className="console-label text-muted-foreground px-2 pt-3 pb-1">{group.label}</p>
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
                    active={entry.path === absolute(doc ?? "")}
                    onClick={() => open(entry)}
                  />
                ))}
              </div>
            ))}

            {!error && listing && entries.length === 0 && (
              <p className="text-muted-foreground px-2 py-3 text-xs">
                This folder is empty. A chat can write files into it.
              </p>
            )}

            {project.chats.length > 0 && (
              <>
                <p className="console-label text-muted-foreground px-2 pt-3 pb-1">Chats</p>
                {project.chats.map((chat) => (
                  <RailRow
                    key={chat.id}
                    icon={<MessageSquare className="h-3.5 w-3.5" />}
                    name={chat.title || "New chat"}
                    note={formatRelativeDate(chat.lastActivityAt)}
                    href={`/dashboard/coder/${project.id}/${chat.id}`}
                  />
                ))}
              </>
            )}
          </div>
        </GlassPanel>
      </div>

      <div className={cn("min-h-0 min-w-0 flex-1", doc ? "flex" : "hidden md:flex")}>
        <GlassPanel className="flex min-h-0 w-full flex-col overflow-hidden">
          {doc ? (
            <>
              <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[11px]">{doc}</p>
                  <p className="text-muted-foreground text-[10.5px]">
                    {opened
                      ? `${formatRelativeDate(new Date(opened.modified))} · ${humanBytes(opened.size)}`
                      : "reading…"}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="md:hidden"
                  aria-label="Back to the files"
                  onClick={() => router.push("/dashboard/coder/" + project.id)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden p-3">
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
              <Separator className="mx-auto my-1 max-w-16" />
              <p className="text-muted-foreground font-mono text-[10px]">{project.repoPath}</p>
            </div>
          )}
        </GlassPanel>
      </div>
    </div>
  );
}
