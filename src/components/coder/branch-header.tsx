"use client";

import { useState } from "react";
import { Check, ChevronDown, GitBranch, GitBranchPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { NewBranchDialog } from "./branch-dialog";
import { PullRequestBadge } from "./pull-request-badge";
import { useBranches, type CoderPullRequest, type CoderSessionState } from "./use-coder-data";
import type { useGitActions } from "./use-git-actions";

/**
 * The branch this checkout is on, and where it stands.
 *
 * One line of words, not a row of sync icons: fetch, pull and push live in
 * the panel footer's menu, because they are decisions to make, not things to
 * watch.
 */
export function BranchHeader({
  sessionId,
  state,
  actions,
  pullRequest,
}: {
  sessionId: string;
  state: CoderSessionState;
  actions: ReturnType<typeof useGitActions>;
  pullRequest: CoderPullRequest | null;
}) {
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const branches = useBranches(sessionId, branchMenuOpen);

  const switchTo = async (name: string) => {
    setBranchMenuOpen(false);
    if (name === state.branch) return;
    await actions.run({ action: "branch", name }, `Switched to ${name}`);
  };

  return (
    <div className="shrink-0 space-y-1 border-b px-3 py-2">
      <div className="flex items-center gap-2">
        <DropdownMenu open={branchMenuOpen} onOpenChange={setBranchMenuOpen}>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="xs"
                className="min-w-0 flex-1 gap-1 px-1.5 font-mono text-[11px]"
                aria-label="Branches"
                title={
                  state.upstream ? `Tracking ${state.upstream}` : "This branch has no upstream"
                }
                disabled={actions.busy}
              />
            }
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 truncate">{state.branch || "—"}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 min-w-52 overflow-y-auto">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Switch branch</DropdownMenuLabel>
              {branches.loading && (
                <SkeletonRegion
                  label="Reading the branches"
                  className="flex flex-col gap-1 px-2 py-1.5"
                >
                  {[0, 1, 2].map((index) => (
                    <div key={index} className="flex items-center gap-1.5">
                      <Skeleton className="h-3.5 w-3.5 shrink-0 rounded-md" />
                      <Skeleton
                        className={cn(
                          "h-3 rounded-md",
                          index === 0 ? "w-28" : index === 1 ? "w-20" : "w-24",
                        )}
                      />
                    </div>
                  ))}
                </SkeletonRegion>
              )}
              {branches.error && (
                <p className="text-destructive px-2 py-1.5 text-xs break-words">{branches.error}</p>
              )}
              {branches.branches.map((branch) => (
                <DropdownMenuItem
                  key={branch.name}
                  onClick={() => void switchTo(branch.name)}
                  disabled={branch.current}
                  className="font-mono text-xs"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                  {branch.current && <Check className="h-3.5 w-3.5 shrink-0" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setNewBranchOpen(true)}>
              <GitBranchPlus className="h-3.5 w-3.5" />
              New branch…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
          {state.ahead > 0 && `${state.ahead} ahead`}
          {state.ahead > 0 && state.behind > 0 && " · "}
          {state.behind > 0 && (
            <span className="text-amber-600 dark:text-amber-400">{state.behind} behind</span>
          )}
          {state.ahead === 0 && state.behind === 0 && "Up to date"}
        </span>
      </div>

      {pullRequest && (
        <div className="flex min-w-0 items-center gap-1.5">
          <PullRequestBadge pullRequest={pullRequest} />
        </div>
      )}

      <NewBranchDialog
        open={newBranchOpen}
        onOpenChange={setNewBranchOpen}
        onCreate={(name) =>
          actions.run({ action: "branch", name, create: true }, `Created ${name}`)
        }
      />
    </div>
  );
}
