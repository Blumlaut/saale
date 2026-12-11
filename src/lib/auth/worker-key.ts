import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * The answer a route gives when the worker's key is missing or wrong, so an
 * internal endpoint only has to say `if (denied) return denied`.
 */
export function requireWorkerKey(request: NextRequest): NextResponse | null {
  const expected = process.env.WORKER_API_KEY ?? "";
  if (expected && request.headers.get("x-worker-key") === expected) return null;
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
