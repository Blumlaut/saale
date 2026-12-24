"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { fetchJson } from "@/lib/http";
import { isBinaryFile, previewKindFromPath } from "@/lib/editor/editor-utils";
import { cn } from "@/lib/utils";
import { DiffView } from "./change-list";
import { DiscardChangesDialog } from "./discard-dialog";
import { DiffImage } from "./diff-image";
import { splitPath } from "./commit-files";
import type { useGitActions } from "./use-git-actions";
import type { CoderChange, CoderSessionState } from "./use-coder-data";

/** Test files are rarely what a review checks, so they fold into one line. */
const TEST_FILE = /\.(test|spec)\.[cm]?[tj]sx?$|__tests__\//;

/** How many rows a list mounts before the rest wait for a click. */
const CHANGE_PAGE = 100;

/** One changed file: its name and line counts, and its diff when opened. */
function ChangeRow({
  sessionId,
  change,
  open,
  onToggle,
  onDiscard,
}: {
  sessionId: string;
  change: CoderChange;
  open: boolean;
  onToggle: () => void;
  onDiscard: (change: CoderChange) => void;
}) {
  const { dir, name } = splitPath(change.path);
  const [diff, setDiff] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const toggle = () => {
    if (!open && diff === null && !isBinaryFile(change.path)) {
      setLoadingDiff(true);
      setDiffError(null);
      const query = new URLSearchParams({ path: change.path });
      if (change.staged && !change.unstaged) query.set("staged", "1");
      fetchJson<{ diff: string }>(
        `/api/coder/sessions/${encodeURIComponent(sessionId)}/diff?${query.toString()}`,
      )
        .then((body) => setDiff(body.diff))
        .catch((err: unknown) => {
          console.error(`Failed to load the diff for ${change.path}:`, err);
          setDiffError(err instanceof Error ? err.message : "Could not read this diff.");
        })
        .finally(() => setLoadingDiff(false));
    }
    onToggle();
  };

  const binary = isBinaryFile(change.path);
  const image = binary && previewKindFromPath(change.path) === "image";
  const counts =
    change.added === null && change.deleted === null ? null : (
      <span className="text-[11px] tabular-nums">
        <span className="text-emerald-600 dark:text-emerald-400">+{change.added ?? 0}</span>{" "}
        <span className="text-red-600 dark:text-red-400">−{change.deleted ?? 0}</span>
      </span>
    );
  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        title={change.originalPath ? `${change.originalPath} → ${change.path}` : change.path}
        className="hover:bg-accent/60 flex w-full items-center gap-2 py-1.5 pr-2 pl-3 text-left transition-colors"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs">{name}</span>
          <span className="text-muted-foreground block truncate font-mono text-[10px]">
            {dir}
            {change.conflicted ? " · conflict" : ""}
          </span>
        </span>
        {counts}
      </button>
      {open && (
        <>
          <div className="border-b">
            {loadingDiff && (
              <SkeletonRegion label="Reading the diff" className="flex flex-col gap-1.5 px-3 py-2">
                {["w-3/4", "w-1/2", "w-5/6", "w-2/3"].map((width, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Skeleton className="h-2.5 w-4 shrink-0 rounded-md" />
                    <Skeleton className={cn("h-2.5 rounded-md", width)} />
                  </div>
                ))}
              </SkeletonRegion>
            )}
            {diffError && (
              <p className="text-destructive px-3 py-2 text-xs break-words">{diffError}</p>
            )}
            {diff !== null && <DiffView diff={diff} />}
            {binary &&
              (image ? (
                <DiffImage sessionId={sessionId} path={change.path} />
              ) : (
                <p className="text-muted-foreground px-3 py-2 text-xs">
                  A binary file has no text to show.
                </p>
              ))}
            {change.conflicted && (
              <p className="text-muted-foreground px-3 py-2 text-xs">
                git could not merge this file. Ask the agent to resolve it, or discard it to start
                over.
              </p>
            )}
          </div>
          <div className="flex items-center border-b px-3 py-1.5">
            <Button
              variant="ghost"
              size="xs"
              className="text-destructive hover:text-destructive gap-1"
              onClick={() => onDiscard(change)}
            >
              <Trash2 className="h-3 w-3" />
              {change.untracked ? "Delete file" : "Discard changes"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What the agent changed, as a plain list.
 *
 * No staged and unstaged split: staging is the commit box's business, and a
 * reviewer reads one list, not two. One file is open at a time, and test
 * files fold into a single line, the way a diff panel reads.
 */
export function ChangesView({
  sessionId,
  state,
  actions,
}: {
  sessionId: string;
  state: CoderSessionState;
  actions: ReturnType<typeof useGitActions>;
}) {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [limit, setLimit] = useState(CHANGE_PAGE);
  const [testsOpen, setTestsOpen] = useState(false);
  const [discarding, setDiscarding] = useState<CoderChange[]>([]);

  const { main, tests } = useMemo(() => {
    const tests: CoderChange[] = [];
    const main: CoderChange[] = [];
    for (const change of state.changes) {
      (TEST_FILE.test(change.path) ? tests : main).push(change);
    }
    return { main, tests };
  }, [state.changes]);

  if (state.changes.length === 0) {
    return (
      <p className="text-muted-foreground px-3 py-3 text-xs">
        No changes yet. The agent&apos;s edits will show up here as it works.
      </p>
    );
  }

  const shown = main.slice(0, limit);
  const hidden = main.length - shown.length;

  return (
    <div className="flex min-h-0 flex-col">
      {shown.map((change) => (
        <ChangeRow
          key={change.path}
          sessionId={sessionId}
          change={change}
          open={openPath === change.path}
          onToggle={() => setOpenPath((current) => (current === change.path ? null : change.path))}
          onDiscard={(target) => setDiscarding([target])}
        />
      ))}
      {hidden > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground mx-2 my-1.5 gap-1.5 self-center"
          onClick={() => setLimit((value) => value + CHANGE_PAGE)}
        >
          <ChevronDown className="h-3 w-3" />
          Show {hidden} more
        </Button>
      )}
      {tests.length > 0 && (
        <div className="border-b">
          <Button
            variant="ghost"
            aria-expanded={testsOpen}
            onClick={() => setTestsOpen((value) => !value)}
            className="hover:bg-accent/40 flex h-auto w-full items-center gap-2 py-1.5 pr-1 pl-3 text-left transition-colors"
          >
            <ChevronDown
              className={cn(
                "text-muted-foreground h-3 w-3 shrink-0 -rotate-90 transition-transform",
                testsOpen && "rotate-0",
              )}
            />
            <span className="text-muted-foreground text-xs">
              {tests.length} test file{tests.length === 1 ? "" : "s"}
            </span>
          </Button>
          {testsOpen &&
            tests.map((change) => (
              <ChangeRow
                key={change.path}
                sessionId={sessionId}
                change={change}
                open={openPath === change.path}
                onToggle={() =>
                  setOpenPath((current) => (current === change.path ? null : change.path))
                }
                onDiscard={(target) => setDiscarding([target])}
              />
            ))}
        </div>
      )}
      <DiscardChangesDialog
        changes={discarding}
        onOpenChange={(open) => !open && setDiscarding([])}
        onConfirm={async (targets) =>
          actions.run({ action: "discard", paths: targets.map((target) => target.path) })
        }
      />
    </div>
  );
}
