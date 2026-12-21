import { usePolling } from "@/hooks/use-polling";

/** How often a list asks again while the server is still working on a row. */
export const ROW_WORK_POLL_MS = 2_000;

/**
 * Ask the server again while it is still moving a row.
 *
 * A delete or an archive answers before the work is done, so the row stays in
 * the list until the server finishes and there is no event to wait for. `busy`
 * is the list's own answer to "is anything still going", which stops the
 * polling as soon as the last row is done.
 */
export function useRowWorkPoll(busy: boolean, refresh: () => void): void {
  usePolling(refresh, ROW_WORK_POLL_MS, busy);
}
