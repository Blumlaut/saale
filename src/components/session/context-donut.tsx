"use client";

import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCost, formatTokens } from "@/lib/format";
import {
  mergeTurnStats,
  TURN_STATS_PARTS,
  type TurnStats,
  type TurnStatsPart,
} from "@/lib/pi/turn-stats";
import { cn } from "@/lib/utils";

/** The plain word for each slice, for its hover hint. */
const PART_LABELS: Record<TurnStatsPart, string> = {
  systemPrompt: "System prompt",
  tools: "Tools",
  userMessages: "Your messages",
  responses: "Responses",
};

/** The chart tone each slice wears. */
const PART_TONES: Record<(typeof TURN_STATS_PARTS)[number], string> = {
  systemPrompt: "var(--chart-1)",
  tools: "var(--chart-3)",
  userMessages: "var(--chart-4)",
  responses: "var(--chart-2)",
};

const RADIUS = 40;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * How full the context window is, as a donut.
 *
 * The panel's glance view: one percentage, one sentence, and the slices in
 * plain words. The full numbers stay in the card the composer's ring and a
 * response's timestamp open, where someone asked for them.
 */
export function ContextDonut({ turns }: { turns: ReadonlyArray<TurnStats | undefined> }) {
  const [focused, setFocused] = useState<TurnStatsPart | null>(null);
  const stats = mergeTurnStats(turns);
  if (!stats) return null;

  const { context, model, cost } = stats;
  const parts = TURN_STATS_PARTS.map((key) => ({
    key,
    tokens: context.parts[key],
    tone: PART_TONES[key],
  }));
  const partTotal = parts.reduce((sum, part) => sum + part.tokens, 0);
  const contextPercent =
    context.tokens !== null && context.window > 0
      ? Math.min(Math.round((context.tokens / context.window) * 100), 100)
      : null;

  const slices = parts.map((part, index) => {
    const fraction = partTotal > 0 ? part.tokens / partTotal : 0;
    const offset =
      partTotal > 0
        ? (parts.slice(0, index).reduce((sum, prior) => sum + prior.tokens, 0) / partTotal) *
          CIRCUMFERENCE
        : 0;
    return { ...part, dash: fraction * CIRCUMFERENCE, offset };
  });

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span
          className="text-sm font-medium"
          title={model.name || model.responseModel || "unknown"}
        >
          {model.name || model.responseModel || "unknown"}
        </span>
        {cost > 0 && (
          <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
            {formatCost(cost)} so far
          </span>
        )}
      </div>

      <div className="mt-3 flex items-center gap-3">
        <svg
          width="96"
          height="96"
          viewBox="0 0 96 96"
          role="img"
          aria-label={
            contextPercent === null ? "Context usage unknown" : `Context ${contextPercent}% full`
          }
          className="shrink-0 -rotate-90"
        >
          <circle
            cx="48"
            cy="48"
            r={RADIUS}
            fill="none"
            strokeWidth="10"
            className="stroke-muted"
          />
          {slices.map((slice) => (
            <Tooltip key={slice.key}>
              <TooltipTrigger
                onMouseEnter={() => setFocused(slice.key)}
                onMouseLeave={() => setFocused(null)}
                onFocus={() => setFocused(slice.key)}
                onBlur={() => setFocused(null)}
                render={
                  <circle
                    cx="48"
                    cy="48"
                    r={RADIUS}
                    fill="none"
                    stroke={slice.tone}
                    strokeWidth="10"
                    strokeDasharray={`${Math.max(slice.dash - 1.5, 0)} ${CIRCUMFERENCE}`}
                    strokeDashoffset={-slice.offset}
                    tabIndex={0}
                    className={cn(
                      "transition-opacity outline-none",
                      focused !== null && focused !== slice.key && "opacity-30",
                    )}
                  />
                }
              />
              <TooltipContent>{PART_LABELS[slice.key]}</TooltipContent>
            </Tooltip>
          ))}
        </svg>
        <div className="min-w-0">
          <p className="text-xl leading-none font-medium tabular-nums">
            {contextPercent === null ? "—" : `${contextPercent}%`}
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            {context.tokens === null
              ? "Context not reported yet."
              : context.window > 0
                ? `of the ${formatTokens(context.window)} token window`
                : `${formatTokens(context.tokens)} tokens used`}
          </p>
        </div>
      </div>
    </div>
  );
}
