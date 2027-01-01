"use client";

import { memo, useCallback, useMemo } from "react";
import type { Config, VisualizationSpec } from "vega-embed";
import { CodeBlock } from "./code-block";
import { useRichBlock, type RichBlockContext } from "./use-rich-block";
import type { RichBlockTheme } from "./rich-block-theme";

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
/** Spec keys that make a mark read rows other than the ones at the top of the spec. */
const DERIVED_SHAPES = [
  "transform",
  "layer",
  "facet",
  "spec",
  "concat",
  "hconcat",
  "vconcat",
  "repeat",
] as const;

type ChartSpec = Record<string, unknown>;

/**
 * A `vega-lite` fence, drawn in place. A spec that is unreadable, fetches its
 * data, or that vega refuses falls back to the code block.
 */
export const VegaChart = memo(function VegaChart({ spec }: VegaChartProps) {
  const parsed = useMemo(() => parseSpec(spec), [spec]);

  const draw = useCallback(
    async (element: HTMLDivElement, { theme, isCancelled }: RichBlockContext) => {
      if (!parsed) return;
      const [{ default: embed }, { expressionInterpreter }] = await Promise.all([
        import("vega-embed"),
        import("vega-interpreter"),
      ]);
      if (isCancelled()) return;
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
      if (isCancelled()) {
        result.finalize();
        return;
      }
      // Vega logs a bad axis format and resolves with an empty svg, so a
      // resolved embed can still have drawn nothing. Fall back to the source.
      if (!hasDrawn(element)) {
        console.error("A Vega-Lite chart drew an empty svg:", parsed);
        result.finalize();
        throw new Error("Vega-Lite chart drew nothing");
      }
      return result.finalize;
    },
    [parsed],
  );

  const { containerRef, failed } = useRichBlock(spec, "Vega-Lite chart", draw);

  if (!parsed || failed) return <CodeBlock>{spec}</CodeBlock>;

  return (
    <div
      data-rich-block="vega-lite"
      className="my-3 w-full min-w-[min(20rem,100%)] overflow-hidden last:mb-0"
    >
      <div ref={containerRef} className="w-full" />
    </div>
  );
});

/** Whether the embed left anything drawn. A failed draw still leaves the frame and axes. */
function hasDrawn(element: HTMLDivElement): boolean {
  return (
    [...element.querySelectorAll("svg g.marks")].some((group) => group.childElementCount > 0) ||
    element.querySelector("svg text") !== null
  );
}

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

  const rows = rowsOf(spec);
  const unknown = unknownFields(spec, rows);
  if (unknown.length > 0) {
    // Vega draws the axis for a field the rows never had and leaves the plot
    // empty, which reads as a broken chart rather than a wrong spec.
    const carried = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    console.error(
      `Refusing a Vega-Lite spec whose encoding names fields the rows do not have: ${unknown.join(
        ", ",
      )}. The rows carry: ${carried.join(", ")}.`,
    );
    return null;
  }

  return spec;
}

/**
 * The fields the encoding names that no row carries. Only a single view with
 * its rows at the top is checked: anywhere else the marks read fields the spec
 * builds, and a name that is not in the source is expected.
 */
function unknownFields(spec: ChartSpec, rows: ChartSpec[]): string[] {
  if (DERIVED_SHAPES.some((key) => key in spec)) return [];
  if (rows.length === 0) return [];

  const carried = new Set(rows.flatMap((row) => Object.keys(row)));
  const named = encodedFields(spec.encoding);
  // A dotted name reaches into a nested object, and the rows carry its root.
  return [...new Set(named.filter((field) => !carried.has(field.split(".")[0] ?? field)))];
}

/** The inline rows, or none when the data is a name, a sequence or a url. */
function rowsOf(spec: ChartSpec): ChartSpec[] {
  const data = spec.data;
  if (typeof data !== "object" || data === null) return [];
  const values = (data as { values?: unknown }).values;
  if (!Array.isArray(values)) return [];
  return values.filter(
    (row): row is ChartSpec => typeof row === "object" && row !== null && !Array.isArray(row),
  );
}

/** Every `field` named by the encoding, `tooltip` and `detail` lists included. */
function encodedFields(encoding: unknown): string[] {
  if (typeof encoding !== "object" || encoding === null) return [];

  const fields: string[] = [];
  for (const channel of Object.values(encoding)) {
    for (const definition of Array.isArray(channel) ? channel : [channel]) {
      if (typeof definition !== "object" || definition === null) continue;
      const field = (definition as { field?: unknown }).field;
      if (typeof field === "string") fields.push(field);
    }
  }
  return fields;
}

/** Whether any part of the spec points its data at a url instead of carrying it inline. */
function fetchesData(spec: ChartSpec): boolean {
  const seen = new Set<object>();
  const walk = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null || seen.has(value)) return false;
    seen.add(value);
    if ("data" in value && isUrlData((value as { data?: unknown }).data)) return true;
    return Object.values(value).some(walk);
  };
  return walk(spec);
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
