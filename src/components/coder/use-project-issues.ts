"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJson, putJson } from "@/lib/http";
import type { ThreadKind } from "@/lib/coder/issue-path";
import type { PinnedThread, ProjectIssuesList, ProjectThreadView } from "@/lib/coder/issue-types";

/** How often an open view re-reads GitHub while the tab is visible. */
const POLL_MS = 30_000;

/** How often while a triage is in flight, so its answer lands soon after. */
const PENDING_POLL_MS = 4_000;

/** Fired when a project's pins moved, so every view of them reads again. */
export const PROJECT_ISSUES_CHANGED_EVENT = "project-issues-changed";
export interface ProjectIssuesChangedDetail {
  projectId: string;
}

function broadcastProjectIssuesChanged(projectId: string): void {
  window.dispatchEvent(
    new CustomEvent<ProjectIssuesChangedDetail>(PROJECT_ISSUES_CHANGED_EVENT, {
      detail: { projectId },
    }),
  );
}

/** Pin or unpin one thread, then let the rail and the list re-read the pins. */
export async function setThreadPin(
  projectId: string,
  kind: ThreadKind,
  number: number,
  pinned: boolean,
): Promise<PinnedThread[]> {
  const body = await putJson<{ pins: PinnedThread[] }>(
    `/api/coder/projects/${encodeURIComponent(projectId)}/issues/${number}/pin`,
    { kind, pinned },
  );
  broadcastProjectIssuesChanged(projectId);
  return body.pins;
}

/**
 * One JSON read that keeps itself fresh: a re-read is silent, the first read
 * counts as loading, and the window coming back re-reads. `setFast` tightens
 * the poll while something on screen is waiting on the server.
 */
function useJsonFeed<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [fast, setFast] = useState(false);
  const force = useRef(false);
  const latest = useRef(0);

  // A different URL is a different thing, so the previous answer goes with it.
  useEffect(() => {
    setData(null);
    setError(null);
    setFast(false);
    setRefreshing(false);
    force.current = false;
  }, [url]);

  const reload = useCallback((bypassCache = false) => {
    force.current = bypassCache;
    setNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const ticket = ++latest.current;
    const bypass = force.current;
    force.current = false;
    if (bypass) setRefreshing(true);
    const target = bypass ? `${url}${url.includes("?") ? "&" : "?"}refresh=1` : url;
    fetchJson<T>(target)
      .then((body) => {
        if (cancelled || ticket !== latest.current) return;
        setData(body);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled || ticket !== latest.current) return;
        console.error(`Failed to read ${url}:`, err);
        setError(err instanceof Error ? err.message : "Could not read this.");
      })
      .finally(() => {
        if (!cancelled && ticket === latest.current) setRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [url, nonce]);

  useEffect(() => {
    if (!url) return;
    const reread = () => reload();
    const interval = setInterval(
      () => {
        if (document.visibilityState === "visible") reread();
      },
      fast ? PENDING_POLL_MS : POLL_MS,
    );
    window.addEventListener("focus", reread);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", reread);
    };
  }, [url, fast, reload]);

  const refresh = useCallback(() => reload(true), [reload]);

  return { data, error, refreshing, reload, refresh, setFast };
}

/** A project's GitHub issues and pull requests, kept live. */
export function useProjectIssues(projectId: string) {
  const url = `/api/coder/projects/${encodeURIComponent(projectId)}/issues`;
  const { data, error, refreshing, reload, refresh, setFast } = useJsonFeed<ProjectIssuesList>(url);
  const pending =
    !error && (data?.threads.some((thread) => thread.triage?.status === "pending") ?? false);

  useEffect(() => {
    setFast(pending);
  }, [pending, setFast]);

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<ProjectIssuesChangedDetail>).detail;
      if (detail?.projectId === projectId) reload();
    };
    window.addEventListener(PROJECT_ISSUES_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(PROJECT_ISSUES_CHANGED_EVENT, onChange);
  }, [projectId, reload]);

  return { data, error, refreshing, reload, refresh };
}

/** One GitHub thread with its comments and its triage, kept live. */
export function useProjectThread(projectId: string, kind: ThreadKind, number: number) {
  const url = `/api/coder/projects/${encodeURIComponent(projectId)}/issues/${number}?kind=${kind}`;
  const { data, error, refreshing, reload, refresh, setFast } = useJsonFeed<ProjectThreadView>(url);
  const pending = !error && data?.triage?.status === "pending";

  useEffect(() => {
    setFast(pending);
  }, [pending, setFast]);

  return { data, error, refreshing, reload, refresh };
}
