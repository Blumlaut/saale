"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Loader2, Settings, Calendar, Brain } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatRelativeDate } from "@/lib/format";
import { formatModelId } from "@/lib/pi/model-ref";
import { getCronLabel } from "@/lib/jobs/cron-label";
import { JobRowActions } from "@/components/jobs/job-row-actions";
import { RunStatusBadge } from "@/components/jobs/run-status-badge";
import { fetchJson, patchJson, deleteJson } from "@/lib/http";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { GlassPanelHeader } from "@/components/ui/glass-panel";
import { ConfigDisplay } from "@/components/jobs/config-form";
import type { JobSchema } from "@/types/shared";

interface JobConfig {
  cronExpression?: string;
  accountId?: string;
  limit?: number;
  spamThreshold?: number;
  modelId?: string;
  [key: string]: unknown;
}

interface Job {
  id: string;
  type: string;
  enabled: boolean;
  modelId: string | null;
  config: JobConfig;
  lastRunAt: string | null;
  runCount: number;
  runHistoryCount: number;
  latestRunStatus: string | null;
  createdAt: string;
}

interface JobRun {
  id: string;
  status: string;
  output: Record<string, unknown> | null;
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  duration: number | null;
}

interface JobListProps {
  onRefresh?: () => void;
  onEdit?: (job: Job) => void;
  /** The page's action, shown in the panel header. */
  action?: React.ReactNode;
}

/** How often the list re-reads while a run is in flight. */
const RUNNING_POLL_MS = 5000;
/** How often it looks for a run the scheduler started. */
const IDLE_POLL_MS = 30_000;

export function JobList({ onRefresh, onEdit, action }: JobListProps) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [runs, setRuns] = useState<JobRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [schemas, setSchemas] = useState<JobSchema[]>([]);
  const [pendingDelete, setPendingDelete] = useState<Job | null>(null);

  const loadJobs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await fetchJson<{ jobs: Job[] }>("/api/jobs");
        const labelByType = new Map(schemas.map((s) => [s.type, s.label]));
        const sorted = [...data.jobs].sort((a, b) => {
          const labelA = labelByType.get(a.type) ?? a.type;
          const labelB = labelByType.get(b.type) ?? b.type;
          return labelA.localeCompare(labelB);
        });
        setJobs(sorted);

        // Clear runningId for any jobs that are no longer running
        setRunningId((currentId) => {
          if (!currentId) return null;
          const job = data.jobs.find((j) => j.id === currentId);
          if (job && job.latestRunStatus === "running") return currentId;
          return null;
        });
      } catch (err) {
        console.error("Failed to load jobs:", err);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [schemas],
  );

  const loadSchemas = useCallback(async () => {
    try {
      const data = await fetchJson<{ schemas: JobSchema[] }>("/api/jobs/schemas");
      setSchemas(data.schemas ?? []);
    } catch (err) {
      console.error("Failed to load job schemas:", err);
    }
  }, []);

  const loadRuns = useCallback(async (jobId: string, silent = false) => {
    if (!silent) setLoadingRuns(true);
    try {
      const data = await fetchJson<{ runs: JobRun[] }>(`/api/jobs/${jobId}/runs?limit=10`);
      setRuns(data.runs);
    } catch (err) {
      console.error("Failed to load job runs:", err);
    } finally {
      if (!silent) setLoadingRuns(false);
    }
  }, []);

  // Refs for polling. avoids re-creating the loop when callbacks change
  const loadJobsRef = useRef(loadJobs);
  const loadRunsRef = useRef(loadRuns);
  const selectedJobRef = useRef(selectedJob);
  const anyRunningRef = useRef(false);
  // The scheduler starts runs this page cannot see, so the list polls to notice
  // one. Idle it only waits for that start, which is worth far less of a share
  // of the page's traffic than a run's progress is.
  const anyRunning = runningId !== null || jobs.some((job) => job.latestRunStatus === "running");

  useEffect(() => {
    loadJobsRef.current = loadJobs;
    loadRunsRef.current = loadRuns;
    selectedJobRef.current = selectedJob;
    anyRunningRef.current = anyRunning;
  });

  useEffect(() => {
    loadJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial load only
  }, []);

  useEffect(() => {
    loadSchemas();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial load only
  }, []);

  useEffect(() => {
    if (selectedJob) {
      loadRuns(selectedJob.id);
    }
  }, [selectedJob, loadRuns]);

  // Poll silently (no loading states), fast while a run is in flight and
  // slowly otherwise. A hidden tab asks for nothing, and asks again as soon as
  // it is looked at.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") {
        loadJobsRef.current(true);
        if (selectedJobRef.current) {
          loadRunsRef.current(selectedJobRef.current.id, true);
        }
      }
      timer = setTimeout(tick, anyRunningRef.current ? RUNNING_POLL_MS : IDLE_POLL_MS);
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };

    timer = setTimeout(tick, anyRunningRef.current ? RUNNING_POLL_MS : IDLE_POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const handleRun = async (jobId: string) => {
    setRunningId(jobId);
    try {
      await fetchJson(`/api/jobs/${jobId}`, { method: "POST" });
      // Don't clear runningId here. the next silent poll will clear it
      // once the job is no longer in "running" status
    } catch (err) {
      console.error("Failed to start the job:", err);
      setRunningId(null);
    }
  };

  const handleToggle = async (jobId: string, enabled: boolean) => {
    try {
      await patchJson(`/api/jobs/${jobId}`, { enabled });
      setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, enabled } : j)));
      onRefresh?.();
    } catch (err) {
      console.error("Failed to toggle job:", err);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    try {
      await deleteJson(`/api/jobs/${pendingDelete.id}`);
      setJobs((prev) => prev.filter((j) => j.id !== pendingDelete.id));
      onRefresh?.();
      if (selectedJob?.id === pendingDelete.id) {
        setSelectedJob(null);
        setRuns([]);
      }
    } catch (err) {
      console.error("Failed to delete job:", err);
      throw err;
    }
  };

  const jobSchema = selectedJob ? schemas.find((s) => s.type === selectedJob.type) : null;

  const pendingLabel = pendingDelete
    ? (schemas.find((s) => s.type === pendingDelete.type)?.label ?? pendingDelete.type)
    : null;

  return (
    <div className="grid min-h-0 grid-cols-1 gap-4 lg:grid-cols-5">
      {/* Job list */}
      <div className="min-w-0 lg:col-span-2">
        <GlassPanel className="h-full">
          <GlassPanelHeader title="Jobs" action={action} />
          <GlassPanelContent className="min-h-0 flex-1 overflow-y-auto p-0">
            {loading ? (
              <SkeletonRows
                label="Loading jobs"
                rows={4}
                leading="none"
                trailing
                className="p-1"
                rowClassName="gap-3 px-3 py-3"
              />
            ) : jobs.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <p className="text-muted-foreground text-sm">
                  No jobs yet. Create one to run work on a schedule.
                </p>
              </div>
            ) : (
              jobs.map((job, i) => {
                const schema = schemas.find((s) => s.type === job.type);
                return (
                  <div key={job.id}>
                    <div
                      className={cn(
                        "hover:bg-accent/60 flex items-center gap-3 px-4 py-3 transition-colors",
                        selectedJob?.id === job.id && "bg-accent",
                      )}
                    >
                      <button
                        className="min-w-0 flex-1 text-left"
                        onClick={() => setSelectedJob(job)}
                      >
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">
                            {schema?.label ?? job.type}
                          </span>
                          {schema?.usesAi && job.modelId && (
                            <Badge variant="secondary" className="max-w-[12rem] truncate text-xs">
                              <Brain className="mr-1 h-3 w-3" />
                              {formatModelId(job.modelId)}
                            </Badge>
                          )}
                          <Switch
                            checked={job.enabled}
                            onCheckedChange={(checked) => handleToggle(job.id, checked)}
                            onClick={(e) => e.stopPropagation()}
                            className="scale-75"
                          />
                        </div>
                        <div className="text-muted-foreground mt-0.5 flex items-center gap-2 text-xs">
                          {job.config?.cronExpression && (
                            <span className="flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              {getCronLabel(job.config.cronExpression as string)}
                            </span>
                          )}
                          {job.lastRunAt && (
                            <>
                              <span>·</span>
                              <span>{formatRelativeDate(job.lastRunAt)}</span>
                            </>
                          )}
                        </div>
                      </button>
                      <JobRowActions
                        running={job.latestRunStatus === "running"}
                        pendingRun={runningId === job.id}
                        onRun={() => handleRun(job.id)}
                        onEdit={() => onEdit?.(job)}
                        onDelete={() => setPendingDelete(job)}
                      />
                    </div>
                    {i < jobs.length - 1 && <Separator className="px-4" />}
                  </div>
                );
              })
            )}
          </GlassPanelContent>
        </GlassPanel>
      </div>

      {/* Job detail / run history */}
      <div className="min-w-0 lg:col-span-3">
        <GlassPanel className="h-full">
          {selectedJob ? (
            <>
              <GlassPanelHeader title={jobSchema?.label ?? selectedJob.type} />
              <GlassPanelContent className="flex flex-col gap-6">
                {/* Config summary */}
                <div>
                  <h3 className="mb-3 text-sm font-medium">Configuration</h3>
                  <div className="flex flex-col gap-3">
                    {/* Cron */}
                    {selectedJob.config?.cronExpression && (
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-sm">Schedule</span>
                        <span className="text-sm font-medium">
                          {getCronLabel(selectedJob.config.cronExpression as string)}
                          <span className="text-muted-foreground ml-1.5 font-normal">
                            ({selectedJob.config.cronExpression})
                          </span>
                        </span>
                      </div>
                    )}
                    {/* Model override */}
                    {jobSchema?.usesAi && selectedJob.modelId && (
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
                          <Brain className="h-3.5 w-3.5" />
                          AI Model
                        </span>
                        <Badge variant="secondary" className="text-xs">
                          {formatModelId(selectedJob.modelId)}
                        </Badge>
                      </div>
                    )}
                    {jobSchema?.usesAi && !selectedJob.modelId && (
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
                          <Brain className="h-3.5 w-3.5" />
                          AI Model
                        </span>
                        <span className="text-muted-foreground text-xs">Default</span>
                      </div>
                    )}
                    <Separator />
                    {/* Schema-driven fields */}
                    {jobSchema ? (
                      <ConfigDisplay fields={jobSchema.fields} values={selectedJob.config} />
                    ) : (
                      /* Fallback: show raw config */
                      Object.entries(selectedJob.config)
                        .filter(([key]) => key !== "cronExpression")
                        .map(([key, value]) => (
                          <div key={key} className="flex items-center justify-between">
                            <span className="text-muted-foreground text-sm">{key}</span>
                            <span className="text-sm font-medium">
                              {typeof value === "object"
                                ? JSON.stringify(value)
                                : String(value as string | number | boolean)}
                            </span>
                          </div>
                        ))
                    )}
                  </div>
                </div>

                <Separator />

                {/* Run history */}
                <div>
                  <h3 className="mb-3 text-sm font-medium">Run History</h3>
                  {loadingRuns ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
                    </div>
                  ) : runs.length === 0 ? (
                    <p className="text-muted-foreground text-sm">No runs yet</p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {runs.map((run) => (
                        <div key={run.id} className="bg-accent rounded-xl border p-3">
                          <div className="flex items-center justify-between">
                            <RunStatusBadge status={run.status} />
                            <span className="text-muted-foreground text-xs">
                              {run.startedAt ? formatRelativeDate(run.startedAt) : ""}
                            </span>
                          </div>
                          {run.error && (
                            <div className="text-destructive mt-2 text-xs">{run.error}</div>
                          )}
                          {run.output && (
                            <pre className="bg-muted/50 mt-2 max-h-32 overflow-auto rounded-lg p-2 text-xs">
                              {JSON.stringify(run.output, null, 2)}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </GlassPanelContent>
            </>
          ) : (
            <GlassPanelContent className="flex items-center justify-center py-16">
              <div className="text-center">
                <Settings className="text-muted-foreground/30 mx-auto mb-3 h-12 w-12" />
                <p className="text-muted-foreground text-sm">Select a job to view details</p>
              </div>
            </GlassPanelContent>
          )}
        </GlassPanel>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={pendingLabel ? `Delete the ${pendingLabel} job?` : "Delete this job?"}
        description="Its schedule stops and the run history goes with it."
        onOpenChange={(open) => !open && setPendingDelete(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
}
