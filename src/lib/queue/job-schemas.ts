/**
 * Schema definitions for job configuration fields.
 * Each job type declares what config fields it needs.
 * The frontend renders a dynamic form from these schemas.
 *
 * Schemas are derived from handler metadata in jobs/registry.ts.
 * This module re-exports them for backward compatibility.
 */

export type FieldType = "text" | "number" | "select" | "boolean" | "model" | "multiSelect";

export interface FieldDef {
  /** Key used in the config JSON */
  key: string;
  /** Human-readable label */
  label: string;
  /** Optional help text shown below the field */
  description?: string;
  /** Input type */
  type: FieldType;
  /** Default value (used when creating a new job) */
  default?: unknown;
  /** For select type: list of { value, label } options */
  options?: Array<{ value: string; label: string }>;
  /** For number type: minimum value */
  min?: number;
  /** For number type: maximum value */
  max?: number;
  /** For number type: step increment */
  step?: number;
}

export interface JobTypeSchema {
  /** Internal job type identifier */
  type: string;
  /** Display name */
  label: string;
  /** One-line description */
  description: string;
  /** Lucide icon name (imported dynamically) */
  icon: string;
  /** Default cron expression */
  defaultCron: string;
  /** Whether this job uses AI (needs model selection) */
  usesAi?: boolean;
  /** Configuration fields (excluding cronExpression which is always present) */
  fields: FieldDef[];
}

// Re-export from registry. single source of truth
import { jobTypeSchemas as _jobTypeSchemas } from "./jobs/registry";
export { _jobTypeSchemas as jobTypeSchemas };

/** Look up a schema by type */
export function getJobSchema(type: string): JobTypeSchema | undefined {
  return _jobTypeSchemas.find((s) => s.type === type);
}

// minute, hour, day-of-month, month, day-of-week
const CRON_BOUNDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
];

function isValidCronField(field: string, bounds: { min: number; max: number }): boolean {
  if (field === "") return false;
  for (const part of field.split(",")) {
    const [range, step] = part.split("/");
    if (!range || (step !== undefined && (!/^\d+$/.test(step) || Number(step) <= 0))) return false;
    if (range === "*") continue;
    const [low, high] = range.split("-");
    if (
      low === undefined ||
      !/^\d+$/.test(low) ||
      Number(low) < bounds.min ||
      Number(low) > bounds.max
    )
      return false;
    if (
      high !== undefined &&
      (!/^\d+$/.test(high) || Number(high) > bounds.max || Number(high) < Number(low))
    )
      return false;
  }
  return true;
}

/** Validate a job type and its config at write time. Returns an error string, or null when valid. */
export function validateJobConfig(type: unknown, config: unknown): string | null {
  if (typeof type !== "string" || !type) return "Job type is required";
  const schema = getJobSchema(type);
  if (!schema) return `Unknown job type: ${type}`;
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return "Job config must be an object";
  }
  const record = config as Record<string, unknown>;
  const cron = record.cronExpression;
  if (typeof cron !== "string" || cron.trim() === "") return "cronExpression is required in config";
  const cronFields = cron.trim().split(/\s+/);
  if (
    cronFields.length !== 5 ||
    !cronFields.every((field, i) => isValidCronField(field, CRON_BOUNDS[i] ?? { min: 0, max: 0 }))
  ) {
    return `Invalid cronExpression: ${cron}`;
  }
  const allowed = new Set([
    "cronExpression",
    "modelId",
    ...schema.fields.map((field) => field.key),
  ]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return `Unknown config field for ${type}: ${key}`;
  }
  for (const field of schema.fields) {
    const value = record[field.key];
    if (value === undefined) continue;
    switch (field.type) {
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value))
          return `${field.key} must be a number`;
        if (field.min !== undefined && value < field.min)
          return `${field.key} must be at least ${field.min}`;
        if (field.max !== undefined && value > field.max)
          return `${field.key} must be at most ${field.max}`;
        break;
      case "boolean":
        if (typeof value !== "boolean") return `${field.key} must be a boolean`;
        break;
      case "multiSelect":
        if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
          return `${field.key} must be a list of strings`;
        break;
      default:
        if (typeof value !== "string") return `${field.key} must be a string`;
    }
  }
  return null;
}
