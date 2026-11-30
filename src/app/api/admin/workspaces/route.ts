import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import {
  getWorkspaceAudit,
  startMeasurement,
  startMeasurementIfStale,
} from "@/lib/admin/workspaces";

/**
 * What every workspace holds and is doing.
 *
 * Answers from the last walk over the volume, and starts one when those numbers
 * have aged out. The answer names the walk as `measuring`, so the page knows to
 * ask again for the new sizes.
 */
export async function GET(): Promise<NextResponse> {
  const access = await requirePermission("admin", "workspaces");
  if (!access.ok) return access.response;

  await startMeasurementIfStale();
  return NextResponse.json(await getWorkspaceAudit());
}

/** Measure the volume now, however young the last numbers are. */
export async function POST(): Promise<NextResponse> {
  const access = await requirePermission("admin", "workspaces");
  if (!access.ok) return access.response;

  await startMeasurement();
  return NextResponse.json({ measuring: true });
}
