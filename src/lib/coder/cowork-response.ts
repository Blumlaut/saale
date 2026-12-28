import { NextResponse } from "next/server";
import { CoworkError } from "@/lib/cowork/error";

/** A cowork refusal as a response, or null for an error the route has to handle. */
export function coworkErrorResponse(err: unknown): NextResponse | null {
  if (!(err instanceof CoworkError)) return null;
  return NextResponse.json({ error: err.message }, { status: err.status });
}
