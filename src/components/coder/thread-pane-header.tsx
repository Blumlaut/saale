"use client";

import { useRouter } from "next/navigation";
import { ChevronLeft, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { GithubRepoRef } from "@/lib/coder/remote-url";
import { cn } from "@/lib/utils";

/**
 * The top row of an issue or pull request pane: the way back to the project on
 * a phone, what is open, and the refresh and GitHub links.
 */
export function ThreadPaneHeader({
  projectId,
  title,
  repo,
  refreshing,
  onRefresh,
  refreshLabel,
  openUrl,
  openLabel,
}: {
  projectId: string;
  title: string;
  repo: GithubRepoRef;
  refreshing: boolean;
  onRefresh: () => void;
  /** Says what the refresh button reads again, e.g. "Refresh this thread". */
  refreshLabel: string;
  openUrl: string;
  /** Says where the link goes, e.g. "Open on GitHub". */
  openLabel: string;
}) {
  const router = useRouter();

  return (
    <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
      <Button
        variant="ghost"
        size="icon-xs"
        className="md:hidden"
        aria-label="Back to the project"
        onClick={() => router.push(`/dashboard/coder/${projectId}`)}
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{title}</p>
        <p className="text-muted-foreground truncate font-mono text-[10px]">
          {repo.owner}/{repo.name}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={refreshLabel}
        onClick={onRefresh}
        disabled={refreshing}
      >
        <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        nativeButton={false}
        aria-label={openLabel}
        render={<a href={openUrl} target="_blank" rel="noreferrer" />}
      >
        <ExternalLink className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
