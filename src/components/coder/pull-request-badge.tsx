"use client";

import { GitMerge, GitPullRequest, GitPullRequestDraft } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * The pull request a branch is on.
 *
 * The badge's colour is the request's own state, so a red number always means
 * closed. The forge's checks get their own dot beside it, because a check
 * rollup says nothing about where the request stands.
 */

/** What a badge needs to know. A full `CoderPullRequest` satisfies it. */
export interface PullRequestBadgeData {
  number: number;
  /** OPEN, MERGED or CLOSED. */
  state: string;
  draft: boolean;
  url: string;
  title?: string | null;
  checks?: {
    passed: number;
    failed: number;
    pending: number;
    runs: { name: string; outcome: "passed" | "failed" | "pending" }[];
  } | null;
}

/** The dot colour one check earned. */
const OUTCOME_DOT = {
  passed: "bg-emerald-600 dark:bg-emerald-400",
  failed: "bg-red-600 dark:bg-red-400",
  pending: "bg-amber-600 dark:bg-amber-400",
} as const;

/** The dot colour the whole rollup earns, worst check first. */
function checksDot(checks: NonNullable<PullRequestBadgeData["checks"]>): string {
  if (checks.failed > 0) return OUTCOME_DOT.failed;
  if (checks.pending > 0) return OUTCOME_DOT.pending;
  return OUTCOME_DOT.passed;
}

/** Draft, open, merged, closed: grey, green, purple, red. */
export function pullRequestStateTone(
  pullRequest: Pick<PullRequestBadgeData, "state" | "draft">,
): string {
  if (pullRequest.draft) return "text-muted-foreground";
  switch (pullRequest.state.toUpperCase()) {
    case "MERGED":
      return "text-purple-600 dark:text-purple-400";
    case "CLOSED":
      return "text-destructive";
    default:
      return "text-emerald-600 dark:text-emerald-400";
  }
}

/** Whether the forge has merged the request. */
export function pullRequestMerged(pullRequest: Pick<PullRequestBadgeData, "state">): boolean {
  return pullRequest.state.toUpperCase() === "MERGED";
}

/** The word the badge says after the number. */
export function pullRequestStateLabel(
  pullRequest: Pick<PullRequestBadgeData, "state" | "draft">,
): string {
  return pullRequest.draft ? "draft" : pullRequest.state.toLowerCase();
}

/**
 * A pull request badge. A link when the forge gave it a URL, because its page
 * is the next stop; plain text otherwise.
 */
export function PullRequestBadge({
  pullRequest,
  showState = false,
  className,
}: {
  pullRequest: PullRequestBadgeData;
  /** Say the state in words beside the number. */
  showState?: boolean;
  className?: string;
}) {
  const label = pullRequestStateLabel(pullRequest);
  const classes = cn(
    "inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[10px] tabular-nums",
    pullRequestStateTone(pullRequest),
    pullRequest.url && "hover:bg-accent transition-colors",
    className,
  );
  const content = (
    <>
      {pullRequest.draft ? (
        <GitPullRequestDraft className="h-3 w-3" />
      ) : pullRequestMerged(pullRequest) ? (
        <GitMerge className="h-3 w-3" />
      ) : (
        <GitPullRequest className="h-3 w-3" />
      )}
      #{pullRequest.number}
      {showState && <span>{label}</span>}
    </>
  );
  const title = pullRequest.title ? `${pullRequest.title} · ${label}` : undefined;

  return pullRequest.url ? (
    <a href={pullRequest.url} target="_blank" rel="noreferrer" title={title} className={classes}>
      {content}
    </a>
  ) : (
    <span title={title} className={classes}>
      {content}
    </span>
  );
}

/**
 * The check rollup as a dot beside the badge. Hover or focus it to see which
 * checks failed or are still running.
 */
export function PullRequestChecksBadge({
  pullRequest,
  className,
}: {
  pullRequest: Pick<PullRequestBadgeData, "state" | "checks">;
  className?: string;
}) {
  const checks = pullRequest.checks;
  if (!checks) return null;
  // A closed or merged request's checks say nothing about where the work stands.
  const state = pullRequest.state.toUpperCase();
  if (state === "MERGED" || state === "CLOSED") return null;

  const failed = checks.runs.filter((run) => run.outcome === "failed");
  const pending = checks.runs.filter((run) => run.outcome === "pending");
  const summary =
    failed.length > 0
      ? `${failed.length} failed`
      : pending.length > 0
        ? `${pending.length} pending`
        : "all passed";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={`Checks: ${summary}`}
            className={cn("flex h-4 w-4 items-center justify-center rounded", className)}
          />
        }
      >
        <span className={cn("h-2 w-2 rounded-full", checksDot(checks))} />
      </TooltipTrigger>
      <TooltipContent align="start" side="bottom">
        {failed.length === 0 && pending.length === 0 ? (
          <p>All checks passed.</p>
        ) : (
          <ul className="space-y-1">
            {[...failed, ...pending].map((run, index) => (
              <li key={`${run.name}-${index}`} className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn("h-1.5 w-1.5 shrink-0 rounded-full", OUTCOME_DOT[run.outcome])}
                />
                <span className="min-w-0 truncate">{run.name || "check"}</span>
              </li>
            ))}
          </ul>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
