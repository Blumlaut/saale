import { pullRequestStateTone } from "./pull-request-badge";

/** What a thread's state chip says, and the tone it wears. */
export function threadStateChip(thread: { kind: "issue" | "pr"; state: string; draft: boolean }): {
  label: string;
  tone: string;
} {
  if (thread.kind === "pr") {
    return {
      label: thread.draft ? "draft" : thread.state,
      tone: pullRequestStateTone({ state: thread.state, draft: thread.draft }),
    };
  }
  return {
    label: thread.state,
    tone:
      thread.state === "closed"
        ? "text-muted-foreground"
        : "text-emerald-600 dark:text-emerald-400",
  };
}
