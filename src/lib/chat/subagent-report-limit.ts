/**
 * How much of a child's report one carrier keeps.
 *
 * The subagent card, the report message posted into the chat and
 * `subagent_read` all carry the same reply, so they share one bound: a long
 * report reads the same in each. The child's own chat holds all of it.
 */
export const MAX_SUBAGENT_REPORT_CHARS = 16_000;

/** Bound a report to what one carrier keeps, marking the cut. */
export function boundSubagentReport(text: string): string {
  return text.length > MAX_SUBAGENT_REPORT_CHARS
    ? `${text.slice(0, MAX_SUBAGENT_REPORT_CHARS - 1)}…`
    : text;
}
