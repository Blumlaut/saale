"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Folder, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchJson, postJson } from "@/lib/http";
import { broadcastFilesChanged } from "@/lib/files/events";
import { baseName, dirName, relativeToRoot } from "@/lib/files/paths";
import type { FileEntry, FileListing } from "@/lib/files/types";
import { cn } from "@/lib/utils";

export interface FileMoveDialogProps {
  open: boolean;
  /** The entry being moved. Null keeps the dialog closed. */
  entry: FileEntry | null;
  /** Workspace token the API understands: `user`. */
  target: string;
  /** The folder the picker never leaves, absolute. */
  root: string;
  onOpenChange: (open: boolean) => void;
  /** The entry's new path, once it landed. */
  onMoved?: ((path: string) => void) | undefined;
}

/**
 * Pick the folder an entry goes into.
 *
 * The name stays, so the only question is where: the picker walks the tree one
 * folder at a time and never leaves the folder it was opened in, which is how a
 * document cannot be moved out of the project it belongs to.
 */
export function FileMoveDialog({
  open,
  entry,
  target,
  root,
  onOpenChange,
  onMoved,
}: FileMoveDialogProps) {
  const [dir, setDir] = useState(root);
  const [folders, setFolders] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every open starts at the top of the tree being browsed.
  useEffect(() => {
    if (!open) return;
    setDir(root);
    setError(null);
  }, [open, root, entry?.path]);

  useEffect(() => {
    if (!open || root === "") return;
    let cancelled = false;
    setLoading(true);
    fetchJson<FileListing>(
      `/api/files/list?target=${encodeURIComponent(target)}&path=${encodeURIComponent(dir)}`,
    )
      .then((listing) => {
        if (cancelled) return;
        setFolders(
          listing.entries.filter(
            (row) =>
              row.kind === "directory" && !row.name.startsWith(".") && row.path !== entry?.path,
          ),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to list ${dir} to move into:`, err);
        setFolders([]);
        setError(err instanceof Error ? err.message : "Could not read this folder.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, dir, root, target, entry?.path]);

  const crumbs = useMemo(() => {
    const relative = relativeToRoot(root, dir) ?? "";
    const segments = relative.split("/").filter(Boolean);
    return segments.map((name, index) => ({
      name,
      path: `${root}/${segments.slice(0, index + 1).join("/")}`,
    }));
  }, [root, dir]);

  // A folder cannot land in itself, and a move into the folder it is already in
  // would do nothing.
  const sourcePath = entry?.path ?? null;
  const inItself = sourcePath !== null && (dir === sourcePath || dir.startsWith(`${sourcePath}/`));
  const inPlace = sourcePath !== null && dir === dirName(sourcePath);
  const blocked = sourcePath === null || root === "" || inItself || inPlace || busy;

  const move = useCallback(async () => {
    if (!entry || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const body = await postJson<{ path: string }>(
        `/api/files/move?target=${encodeURIComponent(target)}`,
        { path: entry.path, dir },
      );
      // Every view of both folders reads again, without a reload.
      broadcastFilesChanged();
      onMoved?.(body.path);
      onOpenChange(false);
    } catch (err) {
      console.error(`Failed to move ${entry.path} into ${dir}:`, err);
      setError(err instanceof Error ? err.message : "Could not move that.");
    } finally {
      setBusy(false);
    }
  }, [blocked, dir, entry, onMoved, onOpenChange, target]);

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">Move “{entry?.name ?? ""}”</DialogTitle>
          <DialogDescription>It keeps its name. Pick the folder it goes into.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <nav
            aria-label="Destination folder"
            className="flex flex-wrap items-center gap-1 text-[11px]"
          >
            <Button
              variant="ghost"
              size="xs"
              className={cn("px-1", dir === root && "text-foreground")}
              onClick={() => setDir(root)}
            >
              {baseName(root)}
            </Button>
            {crumbs.map((crumb, index) => (
              <span key={crumb.path} className="flex items-center gap-1">
                <ChevronRight className="text-muted-foreground/60 h-3 w-3" />
                <Button
                  variant="ghost"
                  size="xs"
                  className={cn("px-1", index === crumbs.length - 1 && "text-foreground")}
                  onClick={() => setDir(crumb.path)}
                >
                  {crumb.name}
                </Button>
              </span>
            ))}
          </nav>

          <div className="max-h-64 min-h-24 overflow-y-auto rounded-md border p-1">
            {loading ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
              </div>
            ) : folders.length === 0 ? (
              <p className="text-muted-foreground px-2 py-6 text-center text-xs">
                No folders here.
              </p>
            ) : (
              folders.map((folder) => (
                <button
                  key={folder.path}
                  type="button"
                  onClick={() => setDir(folder.path)}
                  className="hover:bg-accent/60 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors"
                >
                  <Folder className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                </button>
              ))
            )}
          </div>

          {inPlace && !inItself && (
            <p className="text-muted-foreground text-xs">It is already in this folder.</p>
          )}
          {error && <p className="text-destructive text-xs break-words">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void move()} disabled={blocked}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
