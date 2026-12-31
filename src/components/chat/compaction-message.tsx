"use client";

import { useState } from "react";
import { formatTokens } from "@/lib/format";
import { cn } from "@/lib/utils";
import { MarkdownRenderer } from "./markdown-renderer";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { Message } from "./types";

/**
 * Compaction message. shows a collapsible summary of what was condensed.
 * Renders as a centered divider with the summary expandable on click.
 */
export function CompactionMessage({
  message,
  isCompacting,
}: {
  message: Message;
  isCompacting?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  const tokensBefore = message.compaction?.tokensBefore ?? 0;

  return (
    <Collapsible open={expanded} onOpenChange={(next) => !isCompacting && setExpanded(next)}>
      <div className="space-y-3">
        {/* Divider with badge */}
        <div className="flex items-center gap-3">
          {/* Left spacer */}
          <div className="bg-muted h-px flex-[1_1_0]" />

          {/* Center badge */}
          <CollapsibleTrigger className="shrink-0" aria-label="Toggle compaction summary">
            <div
              className={cn(
                "border-border bg-muted/50 hover:bg-accent/60 flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-colors",
                isCompacting && "cursor-wait",
              )}
            >
              {isCompacting ? (
                <>
                  <Spinner className="h-3 w-3" />
                  <span className="text-muted-foreground">Summarizing conversation…</span>
                </>
              ) : (
                <>
                  {expanded ? (
                    <ChevronDown className="text-muted-foreground h-3 w-3" />
                  ) : (
                    <ChevronRight className="text-muted-foreground h-3 w-3" />
                  )}
                  <Sparkles className="h-3 w-3" />
                  <span className="text-muted-foreground">
                    {tokensBefore > 0 ? `${formatTokens(tokensBefore)} tokens` : "Compacted"}
                  </span>
                </>
              )}
            </div>
          </CollapsibleTrigger>

          {/* Right spacer */}
          <div className="bg-muted h-px flex-[1_1_0]" />
        </div>

        {/* Expandable summary */}
        <CollapsibleContent>
          {!isCompacting && (
            <div className="mx-auto max-w-2xl">
              <div className="bg-muted border-border rounded-xl border p-4">
                <MarkdownRenderer content={message.content} />
              </div>
            </div>
          )}
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
