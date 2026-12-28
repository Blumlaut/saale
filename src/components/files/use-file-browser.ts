"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { fetchJson, postJson, type FetchError } from "@/lib/http";
import { HIDE_DOTFILES_DEFAULT } from "@/lib/files/config";
import { broadcastFilesChanged } from "@/lib/files/events";
import type { UploadProgress } from "@/lib/files/upload-client";
import { useFolderUpload } from "./use-folder-upload";
import { isBoolean, usePersistedState } from "@/hooks/use-persisted-state";
import type { FileEntry, FileListing } from "@/lib/files/types";

/** Where the browser is, what it is showing, and what is selected. */
export interface FileBrowserController {
  listing: FileListing | null;
  /** Absolute path being browsed; empty until the first listing arrives. */
  path: string;
  loading: boolean;
  /** A background refresh is running over an already-visible listing. */
  refreshing: boolean;
  /** The folder the browser opened at, absolute; empty until the first listing. */
  home: string;
  /** Whether {@link up} has somewhere to go. */
  canGoUp: boolean;
  error: string;
  hideDotfiles: boolean;
  setHideDotfiles: (hide: boolean) => void;
  /** Selected paths, and the rows they resolve to in listing order. */
  selected: Set<string>;
  selectedEntries: FileEntry[];
  toggle: (entry: FileEntry, options?: { range?: boolean }) => void;
  selectAll: () => void;
  clearSelection: () => void;
  open: (path: string) => void;
  up: () => void;
  refresh: () => void;
  createFolder: (name: string) => Promise<boolean>;
  createFile: (name: string) => Promise<boolean>;
  rename: (entry: FileEntry, name: string) => Promise<boolean>;
  remove: (entries: FileEntry[]) => Promise<boolean>;
  upload: (files: File[], options?: { overwrite?: boolean }) => Promise<boolean>;
  /** Where the batch in flight has got to, or null when nothing is uploading. */
  uploadProgress: UploadProgress | null;
  downloadUrl: (entry: FileEntry) => string;
  zipUrl: () => string;
  /** Archive URL for an explicit set of rows. used by a folder's row menu. */
  zipUrlFor: (entries: FileEntry[]) => string;
}

export interface UseFileBrowserOptions {
  /** Workspace token: `user`. */
  target: string;
  /**
   * Where browsing starts, relative to the workspace root. A caller that shows
   * one directory (a worktree) passes it here, and going up stops there.
   */
  startPath?: string;
  onError?: (message: string) => void;
}

/**
 * The file browser's data layer.
 *
 * Two things are deliberately not naive. Every request carries a sequence
 * number and only the newest may write state, so a slow listing cannot replace
 * a folder the user has already left. And navigation keeps the previous listing
 * on screen while the next one loads (`refreshing`) instead of blanking the
 * panel. a folder switch that flashes empty reads as a failure.
 */
export function useFileBrowser({
  target,
  startPath,
  onError,
}: UseFileBrowserOptions): FileBrowserController {
  const [listing, setListing] = useState<FileListing | null>(null);
  const [path, setPath] = useState("");
  const [home, setHome] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [hideDotfiles, setHideDotfiles, preferenceRead] = usePersistedState(
    "files:hideDotfiles",
    HIDE_DOTFILES_DEFAULT,
    { validate: isBoolean },
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const sequence = useRef(0);
  const anchor = useRef<number | null>(null);
  /** The workspace root, for the recovery path. read from a ref so a fetch
   * effect never depends on the listing it is about to replace. */
  const root = useRef("");
  /** The path of the newest request, so a stale reply is discarded. */
  const current = useRef("");
  /** The directory the caller opened the browser at. never navigated above it. */
  const start = useRef(startPath ?? "");

  const report = useCallback(
    (message: string) => {
      onError?.(message);
      toast.error(message);
    },
    [onError],
  );

  const endpoint = useCallback(
    (path: string) => `/api/files/${path}?${new URLSearchParams({ target }).toString()}`,
    [target],
  );

  const fetchListing = useCallback(
    async (dir: string): Promise<FileListing> => {
      const query = new URLSearchParams({ target, hideDotfiles: hideDotfiles ? "1" : "0" });
      if (dir) query.set("path", dir);
      return fetchJson<FileListing>(`/api/files/list?${query.toString()}`);
    },
    [target, hideDotfiles],
  );

  const load = useCallback(
    async (dir: string, options: { quiet?: boolean } = {}) => {
      const ticket = (sequence.current += 1);
      current.current = dir;
      if (options.quiet) setRefreshing(true);
      else setLoading(true);

      try {
        let body: FileListing;
        try {
          body = await fetchListing(dir);
        } catch (err) {
          // The folder went away (an agent deleted or renamed it): step up to
          // the parent rather than leaving the browser pointed at nothing.
          const parent =
            dir && root.current && dir !== root.current
              ? dir.slice(0, dir.lastIndexOf("/")) || root.current
              : "";
          if ((err as FetchError).status !== 404 || !parent) throw err;
          body = await fetchListing(parent);
          if (ticket === sequence.current) setSelected(new Set());
        }

        if (ticket !== sequence.current) return;
        root.current = body.target.root;
        setListing(body);
        setPath(body.path);
        // The server resolves a relative start path, so home is only known here.
        setHome((current) => current || body.path);
        setError("");
      } catch (err) {
        if (ticket !== sequence.current) return;
        setError(err instanceof Error ? err.message : "Could not list this workspace.");
      } finally {
        if (ticket === sequence.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [fetchListing],
  );

  /** Whether the first listing has been asked for. */
  const started = useRef(false);
  /** The dotfile preference the visible listing was read with. */
  const filteredBy = useRef(hideDotfiles);

  // The first listing waits for the stored preference, so a browser that was
  // last left showing dotfiles opens on them instead of asking twice.
  useEffect(() => {
    if (!preferenceRead || started.current) return;
    started.current = true;
    filteredBy.current = hideDotfiles;
    void load(start.current);
  }, [hideDotfiles, load, preferenceRead]);

  // Dotfiles are filtered server-side, so a change reads the folder again.
  useEffect(() => {
    if (!preferenceRead || !started.current || filteredBy.current === hideDotfiles) return;
    filteredBy.current = hideDotfiles;
    void load(current.current, { quiet: true });
  }, [hideDotfiles, load, preferenceRead]);

  // A caller that moves to another directory is browsing another workspace:
  // the rows on screen belong to a root the user is no longer in.
  useEffect(() => {
    const next = startPath ?? "";
    if (next === start.current) return;
    start.current = next;
    if (!preferenceRead) return;
    root.current = "";
    setListing(null);
    setHome("");
    setSelected(new Set());
    void load(next);
  }, [load, preferenceRead, startPath]);

  /** Re-read the current folder after a write, keeping the listing on screen. */
  const afterMutation = useCallback(async () => {
    setSelected(new Set());
    await load(current.current, { quiet: true });
  }, [load]);

  /**
   * Re-read after this browser wrote, and tell the other views to do the same:
   * the rail beside the chat lists the same folder.
   */
  const afterWrite = useCallback(async () => {
    broadcastFilesChanged();
    await afterMutation();
  }, [afterMutation]);

  const createFolder = useCallback(
    async (name: string) => {
      try {
        await postJson(endpoint("mkdir"), { path, name });
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not create that folder.");
        return false;
      }
    },
    [path, endpoint, afterWrite, report],
  );

  const createFile = useCallback(
    async (name: string) => {
      try {
        await postJson(endpoint("create"), { path, name });
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not create that file.");
        return false;
      }
    },
    [path, endpoint, afterWrite, report],
  );

  const rename = useCallback(
    async (entry: FileEntry, name: string) => {
      try {
        await postJson(endpoint("rename"), { path: entry.path, name });
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not rename that.");
        return false;
      }
    },
    [endpoint, afterWrite, report],
  );

  const remove = useCallback(
    async (entries: FileEntry[]) => {
      try {
        for (const entry of entries) {
          await postJson(endpoint("delete"), { path: entry.path });
        }
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not delete that.");
        return false;
      }
    },
    [endpoint, afterWrite, report],
  );

  const { upload, uploadProgress } = useFolderUpload({
    target,
    dir: path,
    onUploaded: afterMutation,
    onError,
  });

  const open = useCallback(
    (next: string) => {
      setSelected(new Set());
      anchor.current = null;
      void load(next);
    },
    [load],
  );

  // A caller that opened one directory keeps the browser inside it, but a
  // breadcrumb to an ancestor is open travel: up climbs from there too.
  const canGoUp = Boolean(listing && path && path !== listing.target.root && path !== home);

  const up = useCallback(() => {
    if (!canGoUp || !root.current) return;
    open(path.slice(0, path.lastIndexOf("/")) || root.current);
  }, [canGoUp, path, open]);

  /** Re-read the current folder without dropping what is on screen. */
  const refresh = useCallback(() => {
    void load(current.current, { quiet: true });
  }, [load]);

  const toggle = useCallback(
    (entry: FileEntry, options: { range?: boolean } = {}) => {
      const order = listing?.entries ?? [];
      const index = order.findIndex((candidate) => candidate.path === entry.path);

      setSelected((currentSelection) => {
        const next = new Set(currentSelection);
        // Shift extends from the last entry touched, which is what a list is
        // expected to do.
        if (options.range && anchor.current !== null && index !== -1) {
          const low = Math.min(anchor.current, index);
          const high = Math.max(anchor.current, index);
          const adding = !currentSelection.has(entry.path);
          for (const candidate of order.slice(low, high + 1)) {
            if (adding) next.add(candidate.path);
            else next.delete(candidate.path);
          }
          return next;
        }

        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        anchor.current = index === -1 ? null : index;
        return next;
      });
    },
    [listing],
  );

  const selectAll = useCallback(() => {
    setSelected(new Set((listing?.entries ?? []).map((entry) => entry.path)));
  }, [listing]);

  const clearSelection = useCallback(() => setSelected(new Set()), []);

  const downloadUrl = useCallback(
    (entry: FileEntry) => {
      const query = new URLSearchParams({ target, path: entry.path, download: "1" });
      return `/api/files/raw?${query.toString()}`;
    },
    [target],
  );

  const zipUrlFor = useCallback(
    (entries: FileEntry[]) => {
      const query = new URLSearchParams({ target, includeDotfiles: hideDotfiles ? "0" : "1" });
      if (current.current) query.set("dir", current.current);
      for (const entry of entries) query.append("path", entry.path);
      return `/api/files/zip?${query.toString()}`;
    },
    [target, hideDotfiles],
  );

  const selectedEntries = (listing?.entries ?? []).filter((entry) => selected.has(entry.path));

  const zipUrl = useCallback(() => zipUrlFor(selectedEntries), [zipUrlFor, selectedEntries]);

  return {
    listing,
    path,
    home,
    canGoUp,
    loading,
    refreshing,
    error,
    hideDotfiles,
    setHideDotfiles,
    selected,
    selectedEntries,
    toggle,
    selectAll,
    clearSelection,
    open,
    up,
    refresh,
    createFolder,
    createFile,
    rename,
    remove,
    upload,
    uploadProgress,
    downloadUrl,
    zipUrl,
    zipUrlFor,
  };
}
