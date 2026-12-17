"use client";

import React, { memo, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import type { ExtraProps } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Pluggable, PluggableList } from "unified";
import { streamBlocks } from "@/lib/chat/stream-blocks";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./code-block";
import { githubAlert } from "./markdown-alerts";
import { useMathPlugins } from "./markdown-math";
import { loneFormulaIsDisplay, moneyIsProse } from "./markdown-math-plugins";
import { MermaidDiagram } from "./mermaid-diagram";
import { VegaChart } from "./vega-chart";

/* ------------------------------------------------------------------ */
/*  Markdown Renderer. liquid glass styling for every element        */
/* ------------------------------------------------------------------ */

interface MarkdownRendererProps {
  content: string;
  className?: string;
  /**
   * Treat single newlines as line breaks (GFM "hard break") instead of
   * merging them. For typed chat input; LLM output writes real markdown
   * line structure and stays on the default.
   */
  hardBreaks?: boolean;
  /**
   * Parse raw HTML in the markdown after sanitizing it, the way GitHub renders
   * an issue or a comment. GitHub bodies carry details, summary and br tags.
   */
  allowHtml?: boolean;
  /**
   * Where an image `src` points. A file preview resolves a relative reference
   * against the file it sits in; a chat has no file to be relative to.
   */
  resolveImageSrc?: ((src: string | Blob | undefined) => string | undefined) | undefined;
  /**
   * Where a link points: the route it should navigate to, or null to leave it
   * alone. A resolved link stays in the app — no target=_blank — and navigates
   * through the caller's own path; anything else keeps the default.
   */
  resolveLinkHref?: ((href: string) => string | null) | undefined;
  /**
   * How a resolved link is followed. Absent, the anchor uses its href and the
   * browser navigates.
   */
  onNavigateLink?: ((route: string) => void) | undefined;
}

/**
 * Built once: `react-markdown` creates its processor on every render, so an
 * array assembled in the component would be a new pipeline each time.
 */
const REMARK_PLUGINS: PluggableList = [remarkGfm, moneyIsProse, loneFormulaIsDisplay, githubAlert];
const REMARK_PLUGINS_HARD_BREAKS: PluggableList = [
  remarkBreaks,
  remarkGfm,
  moneyIsProse,
  loneFormulaIsDisplay,
  githubAlert,
];
const HIGHLIGHT_PLUGIN: Pluggable = [
  rehypeHighlight,
  { detect: true, ignoreMissing: true, placeholderLanguage: "text" },
];
const REHYPE_PLUGINS: PluggableList = [HIGHLIGHT_PLUGIN];
/** GitHub's own HTML, with the few attributes its markdown emits. */
const GITHUB_HTML_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.a ?? []), "title"],
    details: [...(defaultSchema.attributes?.details ?? []), "open"],
    img: [...(defaultSchema.attributes?.img ?? []), "alt", "title", "width", "height"],
  },
};
const REHYPE_HTML_PLUGINS: PluggableList = [
  rehypeRaw,
  [rehypeSanitize, GITHUB_HTML_SCHEMA],
  HIGHLIGHT_PLUGIN,
];

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  className,
  hardBreaks = false,
  allowHtml = false,
  resolveImageSrc,
  resolveLinkHref,
  onNavigateLink,
}: MarkdownRendererProps) {
  return (
    <div className={cn("markdown-body text-sm leading-relaxed", className)}>
      <MarkdownDocument
        content={content}
        hardBreaks={hardBreaks}
        allowHtml={allowHtml}
        resolveImageSrc={resolveImageSrc}
        resolveLinkHref={resolveLinkHref}
        onNavigateLink={onNavigateLink}
      />
    </div>
  );
});

/** One markdown document, without the wrapper around it. */
const MarkdownDocument = memo(function MarkdownDocument({
  content,
  hardBreaks = false,
  allowHtml = false,
  rich = true,
  resolveImageSrc,
  resolveLinkHref,
  onNavigateLink,
}: MarkdownRendererProps & {
  /**
   * Whether a `vega-lite` or `mermaid` fence draws itself. A block still being
   * written does not, or every token would redraw the chart.
   */
  rich?: boolean;
}) {
  const components = useMemo(
    () => buildComponents(rich, resolveImageSrc, resolveLinkHref, onNavigateLink),
    [rich, resolveImageSrc, resolveLinkHref, onNavigateLink],
  );
  const math = useMathPlugins(content);

  const remarkPlugins = useMemo(() => {
    const base = hardBreaks ? REMARK_PLUGINS_HARD_BREAKS : REMARK_PLUGINS;
    return math ? [...base, ...math.remark] : base;
  }, [hardBreaks, math]);
  const rehypePlugins = useMemo(() => {
    const base = allowHtml ? REHYPE_HTML_PLUGINS : REHYPE_PLUGINS;
    return math ? [...base, ...math.rehype] : base;
  }, [allowHtml, math]);
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

/** A block that has stopped changing, so it parses once and stays put. */
const StreamBlock = memo(function StreamBlock({
  content,
  rich,
}: {
  content: string;
  rich: boolean;
}) {
  return <MarkdownDocument content={content} rich={rich} />;
});

/**
 * Markdown whose text is still arriving.
 *
 * Renders one document per block with everything but the last memoized, so a
 * message growing into thousands of characters only pays for the block being
 * written (see `lib/chat/stream-blocks`).
 */
export function StreamingMarkdown({ content, className }: MarkdownRendererProps) {
  const blocks = streamBlocks(content);

  return (
    <div className={cn("markdown-body text-sm leading-relaxed", className)}>
      {blocks.map((block, index) => (
        <StreamBlock key={index} content={block} rich={index < blocks.length - 1} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Component overrides                                               */
/* ------------------------------------------------------------------ */

/** The link override, with the caller deciding where a link goes. */
function linkComponent(
  resolve: (href: string) => string | null,
  onNavigateLink?: (route: string) => void,
) {
  function ResolvedLink({
    className,
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
    const route = href ? resolve(href) : null;
    if (!route) {
      return (
        <a
          className={cn(
            "text-primary decoration-muted-foreground/30 underline-offset-4 transition-colors hover:decoration-current",
            className,
          )}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          {...props}
        >
          {children}
        </a>
      );
    }
    return (
      <a
        className={cn(
          "text-primary decoration-muted-foreground/30 underline-offset-4 transition-colors hover:decoration-current",
          className,
        )}
        href={route}
        {...props}
        onClick={(event) => {
          if (event.defaultPrevented) return;
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          onNavigateLink?.(route);
        }}
      >
        {children}
      </a>
    );
  }
  return ResolvedLink;
}

/** The `img` override, with the caller deciding where `src` points. */
function imageComponent(resolve: (src: string | Blob | undefined) => string | undefined) {
  function ResolvedImage({
    className,
    alt,
    src,
    node: _node,
    ...props
  }: React.ImgHTMLAttributes<HTMLImageElement> & ExtraProps) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- markdown content, not static assets
      <img
        className={cn("mx-auto my-3 max-w-full rounded-xl", className)}
        alt={alt || ""}
        src={resolve(src)}
        {...props}
      />
    );
  }
  return ResolvedImage;
}

/* ------------------------------------------------------------------ */
/*  Fenced charts and diagrams                                       */
/* ------------------------------------------------------------------ */

/** The fence languages that draw themselves, from the markdown contract. */
const VEGA_LITE_LANGUAGE = "vega-lite";
const MERMAID_LANGUAGE = "mermaid";
/** A highlighted code element carries its fence language as a class. */
const FENCE_CLASS = /^language-(.+)$/;

/**
 * A `pre` that hands a chart or diagram fence to its renderer and everything
 * else to the code block.
 */
function RichPre({ node, children, ...props }: React.ComponentProps<"pre"> & ExtraProps) {
  const language = fenceLanguage(node);
  if (language === VEGA_LITE_LANGUAGE) return <VegaChart spec={fenceText(node)} />;
  if (language === MERMAID_LANGUAGE) return <MermaidDiagram code={fenceText(node)} />;
  return <CodeBlock {...props}>{children}</CodeBlock>;
}

/** The same block as text, for a fence that is still arriving. */
function PlainPre({ node: _node, ...props }: React.ComponentProps<"pre"> & ExtraProps) {
  return <CodeBlock {...props} />;
}

/** The language a fence names, read off the `code` element inside its `pre`. */
function fenceLanguage(node: ExtraProps["node"]): string | null {
  const code = node?.children[0];
  if (code?.type !== "element" || code.tagName !== "code") return null;

  const className = code.properties.className;
  if (!Array.isArray(className)) return null;

  for (const value of className) {
    const language = FENCE_CLASS.exec(String(value))?.[1];
    if (language) return language;
  }
  return null;
}

/** The source text of a fence. */
function fenceText(node: ExtraProps["node"]): string {
  return node ? textOf(node) : "";
}

function textOf(node: ExtraProps["node"]): string {
  if (!node) return "";
  return node.children
    .map((child) =>
      child.type === "text" ? child.value : child.type === "element" ? textOf(child) : "",
    )
    .join("");
}

const BASE_COMPONENTS = {
  /* ---- Headings ---- */
  h1: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLHeadingElement> & ExtraProps) => (
    <h1
      className={cn(
        "mt-6 mb-3 text-lg leading-tight font-semibold tracking-tight first:mt-0",
        className,
      )}
      {...props}
    >
      {children}
    </h1>
  ),
  h2: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLHeadingElement> & ExtraProps) => (
    <h2
      className={cn("mt-5 mb-2 text-base leading-snug font-medium first:mt-0", className)}
      {...props}
    >
      {children}
    </h2>
  ),
  h3: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLHeadingElement> & ExtraProps) => (
    <h3
      className={cn("mt-4 mb-2 text-sm leading-snug font-medium first:mt-0", className)}
      {...props}
    >
      {children}
    </h3>
  ),
  h4: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLHeadingElement> & ExtraProps) => (
    <h4
      className={cn("mt-4 mb-1 text-sm leading-snug font-medium first:mt-0", className)}
      {...props}
    >
      {children}
    </h4>
  ),

  /* ---- Paragraphs ---- */
  p: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLParagraphElement> & ExtraProps) => (
    <p className={cn("mb-3 leading-relaxed last:mb-0", className)} {...props}>
      {children}
    </p>
  ),

  /* ---- Links ---- */
  a: ({
    className,
    children,
    node: _node,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps) => (
    <a
      className={cn(
        "text-primary decoration-muted-foreground/30 underline-offset-4 transition-colors hover:decoration-current",
        className,
      )}
      target="_blank"
      rel="noopener noreferrer"
      {...props}
    >
      {children}
    </a>
  ),

  /* ---- Strong / Emphasis ---- */
  strong: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLElement> & ExtraProps) => (
    <strong className={cn("font-semibold", className)} {...props}>
      {children}
    </strong>
  ),
  em: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLElement> & ExtraProps) => (
    <em className={cn("italic", className)} {...props}>
      {children}
    </em>
  ),

  /* ---- Inline code ---- */
  code: ({ node: _node, ...props }: React.ComponentProps<"code"> & ExtraProps) => {
    const { className, children, ...rest } = props;
    /* Block code is rendered via pre > code; this handles inline only */
    return (
      <code
        className={cn(
          "bg-muted/50 text-foreground rounded-md px-1.5 py-0.5 font-mono text-xs",
          className,
        )}
        {...rest}
      >
        {children}
      </code>
    );
  },

  /* ---- Blockquote ---- */
  blockquote: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLQuoteElement> & ExtraProps) => (
    <blockquote
      className={cn("border-muted-foreground/40 text-muted-foreground border-l-2 pl-4", className)}
      {...props}
    >
      {children}
    </blockquote>
  ),

  /* ---- Horizontal rule ---- */
  hr: ({ className, node: _node, ...props }: React.HTMLAttributes<HTMLHRElement> & ExtraProps) => (
    <hr className={cn("border-muted-foreground/15 my-5", className)} {...props} />
  ),

  /* ---- Images ---- */
  img: ({
    className,
    alt,
    node: _node,
    ...props
  }: React.ImgHTMLAttributes<HTMLImageElement> & ExtraProps) => (
    // eslint-disable-next-line @next/next/no-img-element -- markdown content, not static assets
    <img
      className={cn("mx-auto my-3 max-w-full rounded-xl", className)}
      alt={alt || ""}
      {...props}
    />
  ),

  /* ---- Tables ---- */
  table: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableElement> & ExtraProps) => (
    <div className="border-border/40 bg-muted my-4 overflow-x-auto rounded-xl border">
      <table className={cn("w-full border-collapse text-left text-sm", className)} {...props}>
        {children}
      </table>
    </div>
  ),
  thead: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableSectionElement> & ExtraProps) => (
    <thead className={cn(className)} {...props}>
      {children}
    </thead>
  ),
  tbody: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableSectionElement> & ExtraProps) => (
    <tbody className={cn(className)} {...props}>
      {children}
    </tbody>
  ),
  tr: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableRowElement> & ExtraProps) => (
    <tr
      className={cn("border-border/20 border-b transition-colors last:border-b-0", className)}
      {...props}
    >
      {children}
    </tr>
  ),
  th: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableHeaderCellElement> & ExtraProps) => (
    <th
      className={cn(
        "border-border/30 text-foreground bg-card border-b px-4 py-2.5 font-medium",
        className,
      )}
      {...props}
    >
      {children}
    </th>
  ),
  td: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableDataCellElement> & ExtraProps) => (
    <td className={cn("text-muted-foreground px-4 py-2.5", className)} {...props}>
      {children}
    </td>
  ),

  /* ---- Lists ---- */
  ul: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLUListElement> & ExtraProps) => (
    <ul className={cn("mb-3 list-disc pl-5 leading-relaxed last:mb-0", className)} {...props}>
      {children}
    </ul>
  ),
  ol: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLOListElement> & ExtraProps) => (
    <ol className={cn("mb-3 list-decimal pl-5 leading-relaxed last:mb-0", className)} {...props}>
      {children}
    </ol>
  ),
  li: ({
    className,
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLLIElement> & ExtraProps) => (
    <li className={cn("mb-1 last:mb-0", className)} {...props}>
      {children}
    </li>
  ),

  /* ---- Task list items ---- */
  input: ({ checked }: React.InputHTMLAttributes<HTMLInputElement>) => (
    <span className="text-muted-foreground/60 mr-2">{checked ? "☑" : "☐"}</span>
  ),

  /* ---- Line breaks ---- */
  br: () => <br />,
};

const PLAIN_COMPONENTS = { ...BASE_COMPONENTS, pre: PlainPre };
const RICH_COMPONENTS = { ...BASE_COMPONENTS, pre: RichPre };

/** One component map per block, with the caller deciding where images point. */
function buildComponents(
  rich: boolean,
  resolveImageSrc?: (src: string | Blob | undefined) => string | undefined,
  resolveLinkHref?: (href: string) => string | null,
  onNavigateLink?: (route: string) => void,
) {
  const base = rich ? RICH_COMPONENTS : PLAIN_COMPONENTS;
  const components = { ...base };
  if (resolveImageSrc) components.img = imageComponent(resolveImageSrc);
  if (resolveLinkHref) components.a = linkComponent(resolveLinkHref, onNavigateLink);
  return components;
}
