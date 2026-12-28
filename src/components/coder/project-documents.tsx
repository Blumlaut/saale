"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFilesChanged } from "@/hooks/use-files-changed";
import { ArrowUpRight, ChevronLeft, File as FileIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Input } from "@/components/ui/input";
import { FileView } from "@/components/files/file-view";
import { FileSkeleton } from "@/components/files/file-skeleton";
import { fetchJson } from "@/lib/http";
import { formatRelativeDate } from "@/lib/format";
import { dirName } from "@/lib/files/paths";
import { DOC_PARAM, docQuery, documentPath } from "@/lib/coder/doc-path";
import { projectFileTarget } from "@/lib/cowork/types";
import { startChatSession } from "@/lib/chat-session";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { cn, formatFileSize } from "@/lib/utils";
import type { ProjectHeaderInfo } from "./use-project-header";

/**
 * A documents project: its folder and chats on one side, the open document on
 * the other.
 *
 * The open file lives in the query string, so a document has a URL to open,
 * reload and share. A chat keeps the same rail, which is what lets a document
 * be picked while one runs.
 */
export function ProjectDocuments({ project }: { project: ProjectHeaderInfo }) {
  const router = useRouter();
  const params = useSearchParams();
  const doc = params.get(DOC_PARAM);
  const [listing, setListing] = useState<FileListing | null>(null);
  const [listError, setListError] = useState(false);
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const target = projectFileTarget(project.id);

  // The open document's own folder, read for its row: name, size, and whether
  // the file is still there.
  useEffect(() => {
    if (!doc) {
      setListing(null);
      setListError(false);
      return;
    }
    let cancelled = false;
    setListError(false);
    fetchJson<FileListing>(
      `/api/files/list?target=${encodeURIComponent(target)}&path=${encodeURIComponent(dirName(doc))}`,
    )
      .then((body) => {
        if (!cancelled) setListing(body);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to read the folder of ${doc}:`, err);
        setListing(null);
        setListError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [doc, reloadKey, target]);

  // A chat beside the reader renames or deletes the document it is showing, so
  // the row follows the file.
  const reread = useCallback(() => setReloadKey((key) => key + 1), []);
  useFilesChanged(reread);

  const root = listing?.target.root ?? "";
  const opened: FileEntry | null = doc
    ? (listing?.entries.find((entry) => entry.path === documentPath(root, doc)) ?? null)
    : null;
  const missing = doc !== null && listing !== null && opened === null;

  /** A chat's page, with the document that is open going into its panel. */
  const chatHref = (chatId: string) => `/dashboard/coder/${project.id}/${chatId}${docQuery(doc)}`;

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
    <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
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
                  <FileView target={target} entry={opened} initialView="preview" docLinks />
                ) : missing || listError ? (
                  <p className="text-muted-foreground p-2 text-xs">
                    {listError
                      ? "This folder cannot be read, so the file cannot be shown."
                      : "This file is not in the project folder any more."}
                  </p>
                ) : (
                  <FileSkeleton variant="preview" />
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
                Drop files on the list to upload them into this folder.
              </p>
              <p className="text-muted-foreground mt-2 font-mono text-[10px]">{project.repoPath}</p>
            </div>
          )}
        </GlassPanel>
      </div>
    </div>
  );
}
