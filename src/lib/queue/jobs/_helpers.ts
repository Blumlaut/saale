import type { FieldDef } from "@/lib/queue/job-schemas";

/** What the job runner hands a handler: the job's config and the user's model override. */
export interface JobHandlerParams {
  config: Record<string, unknown>;
  userId: string;
  modelId?: string | null;
}

/**
 * Compute word overlap ratio between two titles.
 * Returns a value between 0 (no overlap) and 1 (identical words).
 */
export function titleWordOverlap(a: string, b: string): number {
  const wordsA = new Set(a.toLowerCase().split(/\s+/).filter(Boolean));
  const wordsB = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let matches = 0;
  for (const word of wordsA) {
    if (wordsB.has(word)) matches++;
  }

  // Overlap relative to the smaller set
  const minSize = Math.min(wordsA.size, wordsB.size);
  return matches / minSize;
}

/** Which account a job reads, empty for every account the user has. */
export function accountField(
  label = "Account",
  description = "Leave empty to process all accounts",
): FieldDef {
  return {
    key: "accountId",
    label,
    description,
    type: "select",
    default: "",
    options: [],
  };
}

/** How many emails one run takes. */
export function batchSizeField(options: {
  description: string;
  fallback: number;
  max: number;
}): FieldDef {
  return {
    key: "limit",
    label: "Batch size",
    description: options.description,
    type: "number",
    default: options.fallback,
    min: 1,
    max: options.max,
    step: 1,
  };
}

/** How old an email may be. 0 turns the age limit off. */
export function maxEmailAgeField(options: { verb: string; fallback: number }): FieldDef {
  return {
    key: "maxEmailAge",
    label: "Max email age",
    description: `Only ${options.verb} emails received within this many hours (0 = no limit)`,
    type: "number",
    default: options.fallback,
    min: 0,
    max: 720,
    step: 1,
  };
}

/** The model this job runs on, in place of the user's default. */
export function modelField(description = "Override the default model for this job"): FieldDef {
  return {
    key: "modelId",
    label: "AI Model",
    description,
    type: "model",
    default: "",
  };
}

/** Most sessions one conversation job reads per run. */
export function maxSessionsField(description: string): FieldDef {
  return {
    key: "maxSessionsPerRun",
    label: "Max sessions per run",
    description,
    type: "number",
    default: 10,
    min: 1,
    max: 50,
  };
}

/** The fields the per-email batch jobs open with: account, batch, age window, model. */
export function emailBatchFields(): FieldDef[] {
  return [
    accountField(),
    batchSizeField({
      description: "Number of emails to process per run",
      fallback: 10,
      max: 100,
    }),
    maxEmailAgeField({ verb: "process", fallback: 24 }),
    modelField(),
  ];
}

/** The options a per-email scan job hands its extractor, read off its config. */
export function emailScanOptions(
  config: Record<string, unknown>,
  modelId?: string | null,
): { accountId?: string; limit: number; maxEmailAge: number; modelId?: string | null } {
  return {
    ...(config.accountId ? { accountId: config.accountId as string } : {}),
    limit: (config.limit as number) ?? 20,
    maxEmailAge: (config.maxEmailAge as number) ?? 48,
    ...(modelId ? { modelId } : {}),
  };
}
