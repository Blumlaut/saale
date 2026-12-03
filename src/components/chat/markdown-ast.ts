import type { Plugin } from "unified";

/* ------------------------------------------------------------------ */
/*  The mdast shapes a remark pass reads and rewrites                 */
/* ------------------------------------------------------------------ */

/**
 * The part of a mdast node these passes touch. `data` is how a remark plugin
 * hands a node to hast: `hName` picks the element, `hProperties` its
 * attributes, `hChildren` what goes inside.
 */
export interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    hChildren?: unknown[];
  };
}

/** A remark plugin built from a node visitor. */
export function remarkPass(visit: (node: MarkdownNode) => void): Plugin {
  return () => (tree) => {
    walk(tree as MarkdownNode, visit);
  };
}

function walk(node: MarkdownNode, visit: (node: MarkdownNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
