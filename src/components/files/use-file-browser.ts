"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { fetchJson, postJson, type FetchError } from "@/lib/http";
import { HIDE_DOTFILES_DEFAULT } from "@/lib/files/config";
import { broadcastFilesChanged } from "@/lib/files/events";
import type { UploadProgress } from "@/lib/files/upload-client";
import { useFolderUpload } from "./use-folder-upload";
import { isBoolean, usePersistedState, arrayOf } from "@/hooks/use-persisted-state";
import type { FileEntry, FileListing } from "@/lib/files/types";

/** What one folder of the tree is holding. */
export interface TreeFolder {
  listing: FileListing | null;
  loading: boolean;
  error: string;
}

/** A nested tree of folders, each read when it is first expanded. */
export interface FileBrowserController {
  /** The workspace's label and capabilities, once the root has been read. */
  target: FileListing["target"] | null;
  /** The root listing, or null until it has been read. */
  root: FileListing | null;
  /** Every folder that has been read, by path. */
  folders: Record<string, TreeFolder>;
  /** The folder the browser opened at, absolute; empty until the first listing. */
  home: string;
  loading: boolean;
  /** A background refresh is running over an already-visible tree. */
  refreshing: boolean;
  /** Paths with their children on screen. */
  expanded: Set<string>;
  /** The folder new files and uploads land in: the last folder clicked, else home. */
  activeDir: string;
  hideDotfiles: boolean;
  setHideDotfiles: (hide: boolean) => void;
  /** Selected paths, in visible tree order. */
  selected: Set<string>;
  selectedEntries: FileEntry[];
  /** Visible rows in tree order, for range selection. */
  visibleEntries: FileEntry[];
  toggle: (entry: FileEntry, options?: { range?: boolean }) => void;
  selectAll: () => void;
  clearSelection: () => void;
  /** Expand or collapse a folder, and make it the active folder. */
  toggleFolder: (entry: FileEntry) => void;
  retry: (dir: string) => void;
  refresh: () => void;
  createFolder: (name: string) => Promise<boolean>;
  createFile: (name: string) => Promise<boolean>;
  rename: (entry: FileEntry, name: string) => Promise<boolean>;
  remove: (entries: FileEntry[]) => Promise<boolean>;
  upload: (files: File[], options?: { overwrite?: boolean }) => Promise<boolean>;
  uploadProgress: UploadProgress | null;
  downloadUrl: (entry: FileEntry) => string;
  zipUrl: () => string;
  /** Archive URL for an explicit set of rows. used by a folder's row menu. */
  zipUrlFor: (entries: FileEntry[]) => string;
}

export interface UseFileBrowserOptions {
  target: string;
  startPath?: string;
  onError?: (message: string) => void;
}

/**
 * The file browser's data layer, as a tree.
 *
 * The root loads first. A folder reads when it is expanded, and its listing
 * stays cached until a write or a refresh drops it, so folding and unfolding
 * costs no request. Every request carries a sequence number and only the
 * newest may write state, so a slow listing cannot replace a folder the user
 * has already folded.
 */
export function useFileBrowser({ target, startPath, onError }: UseFileBrowserOptions) {
  const [targetInfo, setTargetInfo] = useState<FileListing["target"] | null>(null);
  const [folders, setFolders] = useState<Record<string, TreeFolder>>({});
  const [home, setHome] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expanded, setExpanded, expandedRead] = usePersistedState<string[]>(
    `files:expanded:${target}`,
    [],
    { validate: arrayOf((value): value is string => typeof value === "string") },
  );
  const [activeDir, setActiveDir] = useState("");
  const [hideDotfiles, setHideDotfiles, preferenceRead] = usePersistedState(
    "files:hideDotfiles",
    HIDE_DOTFILES_DEFAULT,
    { validate: isBoolean },
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const sequence = useRef(new Map<string, number>());
  const anchor = useRef<number | null>(null);
  const root = useRef("");
  const start = useRef(startPath ?? "");
  const loadedRef = useRef(new Set<string>());
  const started = useRef(false);
  const filteredBy = useRef(hideDotfiles);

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

  const fetchFolder = useCallback(
    async (dir: string) => {
      const ticket = (sequence.current.get(dir) ?? 0) + 1;
      sequence.current.set(dir, ticket);
      setFolders((currentFolders) => ({
        ...currentFolders,
        [dir]: {
          listing: currentFolders[dir]?.listing ?? null,
          loading: true,
          error: "",
        },
      }));
      try {
        let body: FileListing;
        try {
          body = await fetchListing(dir);
        } catch (err) {
          // The folder went away (an agent deleted or renamed it): step up to
          // the parent rather than leaving the tree pointed at nothing.
          const parent =
            dir && root.current && dir !== root.current
              ? dir.slice(0, dir.lastIndexOf("/")) || root.current
              : "";
          if ((err as FetchError).status !== 404 || !parent) throw err;
          body = await fetchListing(parent);
        }
        if (sequence.current.get(dir) !== ticket) return;
        root.current = body.target.root;
        setTargetInfo(body.target);
        setFolders((currentFolders) => ({
          ...currentFolders,
          [body.path]: {
            listing: body,
            loading: false,
            error: "",
          },
        }));
        loadedRef.current.add(body.path);
        if (dir === start.current) {
          setHome(body.path);
          setActiveDir((currentActive) => currentActive || body.path);
        }
      } catch (err) {
        if (sequence.current.get(dir) !== ticket) return;
        setFolders((currentFolders) => ({
          ...currentFolders,
          [dir]: {
            listing: currentFolders[dir]?.listing ?? null,
            loading: false,
            error: err instanceof Error ? err.message : "Could not list this folder.",
          },
        }));
      }
    },
    [fetchListing],
  );

  const loadHome = useCallback(
    async (dir: string, quiet = false) => {
      if (quiet) setRefreshing(true);
      else setLoading(true);
      await fetchFolder(dir);
      setLoading(false);
      setRefreshing(false);
    },
    [fetchFolder],
  );

  // First listing waits for the stored preferences, so a browser that was
  // last left showing dotfiles opens on them instead of asking twice.
  useEffect(() => {
    if (!preferenceRead || !expandedRead || started.current) return;
    started.current = true;
    filteredBy.current = hideDotfiles;
    void loadHome(start.current);
  }, [expanded, expandedRead, hideDotfiles, loadHome, preferenceRead]);

  // An expanded folder reads once, when it is expanded.
  useEffect(() => {
    if (!started.current) return;
    const next = new Set(expanded);
    for (const dir of next) {
      if (!loadedRef.current.has(dir) && !folders[dir]?.loading) void fetchFolder(dir);
    }
    // folders only gates the fetch; the expanded set is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, fetchFolder]);

  // Dotfiles are filtered server-side, so a change reads every folder again.
  useEffect(() => {
    if (!preferenceRead || !started.current || filteredBy.current === hideDotfiles) return;
    filteredBy.current = hideDotfiles;
    void refreshLoaded();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideDotfiles, preferenceRead]);

  // A caller that moves to another directory is browsing another workspace:
  // the rows on screen belong to a root the user is no longer in.
  useEffect(() => {
    const next = startPath ?? "";
    if (next === start.current) return;
    start.current = next;
    if (!preferenceRead) return;
    root.current = "";
    loadedRef.current.clear();
    setFolders({});
    setTargetInfo(null);
    setHome("");
    setActiveDir("");
    setSelected(new Set());
    setExpanded([]);
    void loadHome(next);
  }, [loadHome, preferenceRead, setExpanded, startPath]);

  /** Re-read every folder on screen, keeping the tree as it stands. */
  const refreshLoaded = useCallback(async () => {
    const dirs = [...loadedRef.current];
    if (dirs.length === 0) return;
    setRefreshing(true);
    await Promise.all(dirs.map((dir) => fetchFolder(dir)));
    setRefreshing(false);
  }, [fetchFolder]);

  const refresh = useCallback(() => void refreshLoaded(), [refreshLoaded]);

  const retry = useCallback((dir: string) => void fetchFolder(dir), [fetchFolder]);

  const toggleFolder = useCallback(
    (entry: FileEntry) => {
      setActiveDir(entry.path);
      setExpanded((currentExpanded) => {
        const next = new Set(currentExpanded);
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return [...next];
      });
    },
    [setExpanded],
  );

  const reloadLoaded = useCallback(async () => {
    setSelected(new Set());
    await refreshLoaded();
  }, [refreshLoaded]);

  const afterWrite = useCallback(async () => {
    broadcastFilesChanged();
    await reloadLoaded();
  }, [reloadLoaded]);

  const createFolder = useCallback(
    async (name: string) => {
      try {
        await postJson(endpoint("mkdir"), { path: activeDir || home, name });
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not create that folder.");
        return false;
      }
    },
    [activeDir, home, endpoint, afterWrite, report],
  );

  const createFile = useCallback(
    async (name: string) => {
      try {
        await postJson(endpoint("create"), { path: activeDir || home, name });
        await afterWrite();
        return true;
      } catch (err) {
        report(err instanceof Error ? err.message : "Could not create that file.");
        return false;
      }
    },
    [activeDir, home, endpoint, afterWrite, report],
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
    dir: activeDir || home,
    onUploaded: reloadLoaded,
    onError,
  });

  const visibleEntries = useCallback((): FileEntry[] => {
    const open = new Set(expanded);
    const out: FileEntry[] = [];
    const walk = (dir: string) => {
      for (const entry of folders[dir]?.listing?.entries ?? []) {
        out.push(entry);
        if (entry.kind === "directory" && open.has(entry.path)) walk(entry.path);
      }
    };
    if (home) walk(home);
    return out;
  }, [expanded, folders, home]);

  const visible = visibleEntries();
  const selectedEntries = visible.filter((entry) => selected.has(entry.path));

  const toggle = useCallback(
    (entry: FileEntry, options: { range?: boolean } = {}) => {
      const index = visible.findIndex((candidate) => candidate.path === entry.path);
      setSelected((currentSelection) => {
        const next = new Set(currentSelection);
        if (options.range && anchor.current !== null && index !== -1) {
          const low = Math.min(anchor.current, index);
          const high = Math.max(anchor.current, index);
          const adding = !currentSelection.has(entry.path);
          for (const candidate of visible.slice(low, high + 1)) {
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
    [visible],
  );

  const selectAll = useCallback(() => {
    setSelected(new Set(visible.map((entry) => entry.path)));
  }, [visible]);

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
      if (home) query.set("dir", home);
      for (const entry of entries) query.append("path", entry.path);
      return `/api/files/zip?${query.toString()}`;
    },
    [target, hideDotfiles, home],
  );

  const zipUrl = useCallback(() => zipUrlFor(selectedEntries), [zipUrlFor, selectedEntries]);

  const rootListing = home ? (folders[home]?.listing ?? null) : null;

  return {
    target: targetInfo,
    root: rootListing,
    folders,
    home,
    loading,
    refreshing,
    expanded: new Set(expanded),
    activeDir,
    hideDotfiles,
    setHideDotfiles,
    selected,
    selectedEntries,
    visibleEntries: visible,
    toggle,
    selectAll,
    clearSelection,
    toggleFolder,
    retry,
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
