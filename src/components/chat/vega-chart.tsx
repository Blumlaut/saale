"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Config, VisualizationSpec } from "vega-embed";
import { CodeBlock } from "./code-block";
import { useRichBlockTheme, type RichBlockTheme } from "./rich-block-theme";

interface VegaChartProps {
  /** The Vega-Lite JSON written in the fence. */
  spec: string;
}

/** A spec past this size is a document someone pasted, not a chart. */
const MAX_SPEC_BYTES = 64 * 1024;
const MIN_CHART_HEIGHT = 160;
const DEFAULT_CHART_HEIGHT = 260;
const MAX_CHART_HEIGHT = 420;
/** Data the browser would fetch rather than read inline. */
const DATA_URL_PROPERTY = "url";
/** The fence renders at the message's width. */
const CONTAINER_WIDTH = "container";

type ChartSpec = Record<string, unknown>;

/**
 * A `vega-lite` fence, drawn in place. A spec that is unreadable, fetches its
 * data, or that vega refuses falls back to the code block.
 */
export const VegaChart = memo(function VegaChart({ spec }: VegaChartProps) {
  const parsed = useMemo(() => parseSpec(spec), [spec]);
  const theme = useRichBlockTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  /** The source that failed, so the next fence on this instance still draws. */
  const [failedSource, setFailedSource] = useState<string | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!parsed || !element) return;

    let cancelled = false;
    let finalize: (() => void) | undefined;

    void (async () => {
      try {
        const [{ default: embed }, { expressionInterpreter }] = await Promise.all([
          import("vega-embed"),
          import("vega-interpreter"),
        ]);
        if (cancelled) return;
        const result = await embed(element, toRenderable(parsed), {
          mode: "vega-lite",
          actions: false,
          renderer: "svg",
          config: chartConfig(theme),
          // The app's CSP has no `unsafe-eval`. Vega builds its expressions with
          // `Function`, so a production build renders nothing without this.
          ast: true,
          expr: expressionInterpreter,
        });
        if (cancelled) {
          result.finalize();
          return;
        }
        finalize = result.finalize;
      } catch (err) {
        console.error("Failed to render a Vega-Lite chart:", err);
        if (!cancelled) setFailedSource(spec);
      }
    })();

    return () => {
      cancelled = true;
      finalize?.();
    };
  }, [parsed, spec, theme]);

  if (!parsed || failedSource === spec) return <CodeBlock>{spec}</CodeBlock>;

  return (
    <div data-rich-block="vega-lite" className="my-3 overflow-hidden last:mb-0">
      <div ref={containerRef} className="w-full" />
    </div>
  );
});

/** The parsed spec, or null with the reason logged. */
function parseSpec(source: string): ChartSpec | null {
  const bytes = new TextEncoder().encode(source).length;
  if (bytes > MAX_SPEC_BYTES) {
    console.error(`Refusing a Vega-Lite spec of ${bytes} bytes, over the ${MAX_SPEC_BYTES} cap.`);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    console.error("Failed to parse a Vega-Lite fence as JSON:", err);
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    console.error("Refusing a Vega-Lite spec that is not a JSON object:", parsed);
    return null;
  }

  const spec = parsed as ChartSpec;
  if (fetchesData(spec)) {
    console.error("Refusing a Vega-Lite spec whose data comes from a url:", spec);
    return null;
  }
  return spec;
}

/** Whether the spec points its data at a url instead of carrying it inline. */
function fetchesData(spec: ChartSpec): boolean {
  if (isUrlData(spec.data)) return true;
  const datasets = spec.datasets;
  if (typeof datasets !== "object" || datasets === null) return false;
  return Object.values(datasets).some(isUrlData);
}

function isUrlData(data: unknown): boolean {
  return typeof data === "object" && data !== null && DATA_URL_PROPERTY in data;
}

/** The spec with the width and height that fit a message, whatever it asked for. */
function toRenderable(spec: ChartSpec): VisualizationSpec {
  return {
    ...spec,
    width: CONTAINER_WIDTH,
    height: chartHeight(spec),
    autosize: { type: "fit", contains: "padding" },
  } as unknown as VisualizationSpec;
}

function chartHeight(spec: ChartSpec): number {
  const height = typeof spec.height === "number" ? spec.height : DEFAULT_CHART_HEIGHT;
  return Math.min(Math.max(height, MIN_CHART_HEIGHT), MAX_CHART_HEIGHT);
}

/** Vega's defaults, painted with the console's tokens. */
function chartConfig(theme: RichBlockTheme): Config {
  return {
    background: "transparent",
    font: theme.fontFamily,
    range: { category: theme.palette },
    // A mark with no `color` encoding takes vega's own blue, which is neither
    // the console's nor visible on the dark bubble.
    mark: { color: theme.palette[0] ?? theme.foreground },
    axis: {
      labelColor: theme.mutedForeground,
      titleColor: theme.mutedForeground,
      gridColor: theme.border,
      domainColor: theme.border,
      tickColor: theme.border,
      labelFont: theme.fontFamily,
      titleFont: theme.fontFamily,
    },
    legend: {
      labelColor: theme.mutedForeground,
      titleColor: theme.mutedForeground,
      labelFont: theme.fontFamily,
      titleFont: theme.fontFamily,
    },
    title: { color: theme.foreground, font: theme.fontFamily },
    view: { stroke: theme.border },
  };
}
