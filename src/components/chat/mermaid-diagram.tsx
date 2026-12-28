"use client";

import { memo } from "react";
import { CodeBlock } from "./code-block";
import { useRichBlock, type RichBlockContext } from "./use-rich-block";
import type { RichBlockTheme } from "./rich-block-theme";

interface MermaidDiagramProps {
  /** The Mermaid source written in the fence. */
  code: string;
}

type MermaidApi = typeof import("mermaid").default;

/**
 * A `mermaid` fence, drawn in place. Source mermaid cannot parse, or a diagram
 * it cannot render, falls back to the code block.
 */
export const MermaidDiagram = memo(function MermaidDiagram({ code }: MermaidDiagramProps) {
  const { containerRef, failed } = useRichBlock(code, "Mermaid diagram", drawMermaid);

  if (failed) return <CodeBlock>{code}</CodeBlock>;

  return (
    <div data-rich-block="mermaid" className="my-3 overflow-x-auto last:mb-0">
      <div ref={containerRef} className="w-fit min-w-full" />
    </div>
  );
});

async function drawMermaid(
  element: HTMLDivElement,
  { source, theme, isCancelled }: RichBlockContext,
) {
  const { default: mermaid } = await import("mermaid");
  if (isCancelled()) return;
  initializeTheme(mermaid, theme);
  await mermaid.parse(source);
  const { svg } = await mermaid.render(nextRenderId(), source);
  if (isCancelled()) return;
  element.innerHTML = svg;
  pinNaturalWidth(element.querySelector("svg"));
  return () => {
    element.innerHTML = "";
  };
}

/** Mermaid keys its own DOM by render id, so every render takes a fresh one. */
let renderCount = 0;
const nextRenderId = () => `mermaid-chat-${++renderCount}`;

/**
 * Mermaid's config is global and survives the component, so it is applied once
 * per palette and reused by every diagram that follows.
 */
let initializedPalette: string | null = null;

function initializeTheme(mermaid: MermaidApi, theme: RichBlockTheme) {
  const palette = JSON.stringify(theme);
  if (palette === initializedPalette) return;

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    look: "classic",
    fontFamily: theme.fontFamily,
    themeVariables: themeVariables(theme),
  });
  initializedPalette = palette;
}

function themeVariables(theme: RichBlockTheme) {
  return {
    darkMode: theme.mode === "dark",
    background: "transparent",
    fontFamily: theme.fontFamily,
    primaryColor: theme.surface,
    primaryTextColor: theme.foreground,
    primaryBorderColor: theme.border,
    secondaryColor: theme.surface,
    tertiaryColor: theme.surface,
    lineColor: theme.mutedForeground,
    textColor: theme.foreground,
    nodeTextColor: theme.foreground,
    clusterBkg: "transparent",
    clusterBorder: theme.border,
    titleColor: theme.foreground,
    edgeLabelBackground: theme.surface,
    actorBkg: theme.surface,
    actorBorder: theme.border,
    actorTextColor: theme.foreground,
    signalColor: theme.mutedForeground,
    signalTextColor: theme.foreground,
    labelBoxBkgColor: theme.surface,
    labelBoxBorderColor: theme.border,
    labelTextColor: theme.foreground,
    noteBkgColor: theme.surface,
    noteBorderColor: theme.border,
    noteTextColor: theme.foreground,
  };
}

/**
 * Mermaid caps a diagram's svg at its intrinsic width, which squeezes a wide
 * one into the message. Pinning that width keeps the labels legible and lets
 * the box scroll.
 */
function pinNaturalWidth(svg: Element | null) {
  if (!(svg instanceof SVGSVGElement)) return;

  const viewBox = svg.getAttribute("viewBox");
  const width = viewBox ? Number(viewBox.trim().split(/[\s,]+/)[2]) : Number.NaN;
  if (!Number.isFinite(width) || width <= 0) return;

  svg.style.maxWidth = "none";
  svg.setAttribute("width", String(width));
}
