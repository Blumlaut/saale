import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { syncQueueTaskSchedule } from "@/lib/queue";
import { toStoredModelId } from "@/lib/pi/model-ref";
import { newId } from "@/lib/ids";
import { validateJobConfig } from "@/lib/queue/job-schemas";

/**
 * GET /api/jobs. List user's jobs
 */
export async function GET() {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const jobs = await prisma.queueTask.findMany({
    where: { userId: authResult.user.id },
    orderBy: { type: "asc" },
    select: {
      id: true,
      type: true,
      enabled: true,
      modelId: true,
      config: true,
      lastRunAt: true,
      runCount: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: { runs: true },
      },
    },
  });

  // Fetch the latest run for each job (to expose latestRunStatus)
  const jobIds = jobs.map((j) => j.id);
  const latestRuns = jobIds.length
    ? await prisma.$queryRaw<Array<{ taskId: string; status: string }>>(
        Prisma.sql`SELECT DISTINCT ON ("taskId") "taskId", status
                   FROM "TaskRun"
                   WHERE "taskId" = ANY(${jobIds})
                   ORDER BY "taskId", "createdAt" DESC`,
      )
    : [];
  const latestRunMap = new Map<string, string>();
  for (const run of latestRuns) {
    latestRunMap.set(run.taskId, run.status);
  }

  return NextResponse.json({
    jobs: jobs.map(
      (j: {
        id: string;
        type: string;
        enabled: boolean;
        modelId: string | null;
        config: string;
        lastRunAt: Date | null;
        runCount: number;
        createdAt: Date;
        updatedAt: Date;
        _count: { runs: number };
      }) => ({
        id: j.id,
        type: j.type,
        enabled: j.enabled,
        modelId: j.modelId,
        config: JSON.parse(j.config),
        lastRunAt: j.lastRunAt?.toISOString(),
        runCount: j.runCount,
        createdAt: j.createdAt.toISOString(),
        updatedAt: j.updatedAt.toISOString(),
        runHistoryCount: j._count.runs,
        latestRunStatus: latestRunMap.get(j.id) ?? null,
      }),
    ),
  });
}

/**
 * POST /api/jobs. Create a new job
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const { type, enabled, config, modelId } = body;

  if (enabled !== undefined && typeof enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  // Extract modelId from config if not provided at top level
  const jobConfig = config ?? {};
  const validationError = validateJobConfig(type, jobConfig);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: 400 });
  }
  const rawModelId = (modelId ?? jobConfig.modelId) as string | null | undefined;
  const resolvedModelId = rawModelId ? toStoredModelId(rawModelId) : null;
  // Remove modelId from config (it's stored separately on the QueueTask model)
  const { modelId: _configModelId, ...cleanConfig } = jobConfig;

  const job = await prisma.queueTask.create({
    data: {
      id: newId(),
      userId: authResult.user.id,
      type,
      enabled: enabled !== false,
      modelId: resolvedModelId,
      config: JSON.stringify(cleanConfig),
    },
  });

  // Register with BullMQ if enabled (sync handles removal + re-add)
  await syncQueueTaskSchedule(job).catch((err) => {
    console.error(`Failed to schedule job ${job.id}: ${err.message}`);
  });

  return NextResponse.json({
    job: {
      id: job.id,
      type: job.type,
      enabled: job.enabled,
      modelId: job.modelId,
      config: JSON.parse(job.config),
      createdAt: job.createdAt.toISOString(),
    },
  });
}
