/**
 * A job run as Saale reports it.
 *
 * Shared by the job runs API and the `job_logs` tool, so both read the same
 * fields out of a stored run, parsed the same way.
 */

/** One run of a job, as the API and the tools report it. */
export interface TaskRunView {
  id: string;
  status: string;
  input: unknown;
  output: unknown;
  error: string | null;
  /** Omitted while the run has not started, as it has none yet. */
  startedAt?: string;
  /** Omitted while the run has not finished. */
  completedAt?: string;
  /** Wall-clock length, once both ends are known. */
  duration: number | null;
}

/** A stored run, in the shape its readers take. */
export function taskRunView(run: {
  id: string;
  status: string;
  input: string | null;
  output: string | null;
  error: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
}): TaskRunView {
  return {
    id: run.id,
    status: run.status,
    input: run.input ? JSON.parse(run.input) : null,
    output: run.output ? JSON.parse(run.output) : null,
    error: run.error,
    ...(run.startedAt ? { startedAt: run.startedAt.toISOString() } : {}),
    ...(run.completedAt ? { completedAt: run.completedAt.toISOString() } : {}),
    duration:
      run.startedAt && run.completedAt ? run.completedAt.getTime() - run.startedAt.getTime() : null,
  };
}
