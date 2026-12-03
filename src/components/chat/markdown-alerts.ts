import { remarkPass } from "./markdown-ast";

/* ------------------------------------------------------------------ */
/*  GitHub alerts                                                     */
/* ------------------------------------------------------------------ */

interface AlertKind {
  title: string;
  surface: string;
  marker: string;
}

/** GitHub's five callouts, in the palette's semantic tints. */
const ALERTS: Record<string, AlertKind> = {
  note: {
    title: "Note",
    surface: "border-blue-500/60 bg-blue-500/10 dark:border-blue-400/50 dark:bg-blue-400/10",
    marker: "text-blue-600 dark:text-blue-400",
  },
  tip: {
    title: "Tip",
    surface: "border-green-500/60 bg-green-500/10 dark:border-green-400/50 dark:bg-green-400/10",
    marker: "text-green-600 dark:text-green-400",
  },
  important: {
    title: "Important",
    surface: "border-primary/60 bg-primary/10 dark:border-primary/50 dark:bg-primary/10",
    marker: "text-primary",
  },
  warning: {
    title: "Warning",
    surface: "border-amber-500/60 bg-amber-500/10 dark:border-amber-400/50 dark:bg-amber-400/10",
    marker: "text-amber-600 dark:text-amber-400",
  },
  caution: {
    title: "Caution",
    surface: "border-red-500/60 bg-red-500/10 dark:border-red-400/50 dark:bg-red-400/10",
    marker: "text-red-600 dark:text-red-400",
  },
};

const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;

/**
 * `> [!WARNING]` is how a model writes a callout, copying GitHub. Turns the
 * quote into a titled one instead of leaving the marker in the text.
 */
export const githubAlert = remarkPass((node) => {
  if (node.type !== "blockquote" || !node.children) return;
  const first = node.children[0];
  if (first?.type !== "paragraph" || !first.children) return;
  const opener = first.children[0];
  if (opener?.type !== "text" || !opener.value) return;

  const match = ALERT_MARKER.exec(opener.value);
  if (!match) return;

  const kind = match[1]?.toLowerCase();
  const alert = kind ? ALERTS[kind] : undefined;
  if (!alert) return;

  // `> [!NOTE]` on a line of its own leaves an empty paragraph behind.
  const rest = opener.value.slice(match[0].length).trimStart();
  if (rest) {
    opener.value = rest;
  } else if (first.children.length > 1) {
    first.children = first.children.filter((child) => child !== opener);
  } else {
    node.children = node.children.filter((child) => child !== first);
  }

  node.data = {
    ...node.data,
    hProperties: {
      className: `markdown-alert rounded-r-lg border-l-2 py-2 pr-3 pl-4 text-foreground ${alert.surface}`,
    },
  };
  node.children.unshift({
    type: "paragraph",
    data: { hProperties: { className: `mb-1 font-medium ${alert.marker}` } },
    children: [{ type: "text", value: alert.title }],
  });
});
