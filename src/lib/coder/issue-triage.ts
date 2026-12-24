/**
 * Saale's reading of a GitHub issue, through the project's triage model.
 *
 * One triage at a time per issue: a pending row is written before the reading
 * starts, so the rail can say a reading is in flight, and the answer replaces
 * it. The reading is a scout chat of the project: it may read the checkout,
 * has a time limit, and is removed once its answer is recorded. A row whose
 * source changed since it was read is stale, and is read again.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { TRIAGE_CHAT_ORIGIN } from "@/lib/chat/origins";
import { parseTriageAnswer, triagePrompt, type PromptThread } from "./issue-triage-rules";
import { runScoutReading } from "./scout-reading";
import { newId } from "@/lib/ids";

/** A project's triage setup, as the row carries it. */
export interface TriageProject {
  id: string;
  triageModel: string | null;
  triageTimeoutMinutes: number;
}

/** Triages this process is running, so a poll does not ask again. */
const running = new Set<string>();

function runningKey(projectId: string, thread: Pick<PromptThread, "kind" | "number">) {
  return `${projectId}:${thread.kind}:${thread.number}`;
}

/**
 * Start reading one issue, unless this process is already reading it.
 *
 * The pending row is written before this resolves, so a caller that answers
 * right away reports the triage as in flight. The reading runs afterwards.
 */
export async function startTriage(
  userId: string,
  project: TriageProject,
  thread: PromptThread,
): Promise<boolean> {
  const key = runningKey(project.id, thread);
  if (running.has(key)) return false;
  running.add(key);

  const sourceUpdatedAt = new Date(thread.updatedAt);
  try {
    await prisma.coderIssueTriage.upsert({
      where: {
        projectId_kind_number: {
          projectId: project.id,
          kind: thread.kind,
          number: thread.number,
        },
        project: { userId },
      },
      create: {
        id: newId(),
        projectId: project.id,
        kind: thread.kind,
        number: thread.number,
        status: "pending",
        sourceUpdatedAt,
        model: project.triageModel,
      },
      update: {
        status: "pending",
        sourceUpdatedAt,
        model: project.triageModel,
        error: null,
      },
    });
  } catch (err) {
    running.delete(key);
    throw err;
  }

  void runTriage(userId, project, thread, sourceUpdatedAt).finally(() => running.delete(key));
  return true;
}

async function runTriage(
  userId: string,
  project: TriageProject,
  thread: PromptThread,
  sourceUpdatedAt: Date,
): Promise<void> {
  const where = {
    projectId_kind_number: {
      projectId: project.id,
      kind: thread.kind,
      number: thread.number,
    },
    project: { userId },
  };
  try {
    const { reply, model } = await runScoutReading(userId, {
      title: `Triage #${thread.number}: ${thread.title}`,
      origin: TRIAGE_CHAT_ORIGIN,
      projectId: project.id,
      prompt: triagePrompt(thread),
      timeoutMinutes: project.triageTimeoutMinutes,
      purpose: "issue_triage",
      modelOverride: project.triageModel,
      noModelMessage: "No model is set for issue triage. Pick one in Settings → Models.",
      label: "The triage",
      logLabel: "triage",
    });
    const result = parseTriageAnswer(reply);
    if (!result) throw new Error("The model did not answer with a triage.");

    await prisma.coderIssueTriage.update({
      where,
      data: {
        status: "done",
        sourceUpdatedAt,
        model,
        result: result as unknown as Prisma.InputJsonValue,
        error: null,
      },
    });
  } catch (err) {
    console.error(
      `Failed to triage ${thread.kind} #${thread.number} of project ${project.id}:`,
      err,
    );
    await prisma.coderIssueTriage
      .update({
        where,
        data: {
          status: "error",
          error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        },
      })
      .catch((writeErr: unknown) => {
        console.error(`Failed to record the triage failure of #${thread.number}:`, writeErr);
      });
  }
}
