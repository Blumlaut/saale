import { NextResponse } from "next/server";

/** The 404 a machine route answers for an id that is not the caller's. */
export function machineNotFound(): NextResponse {
  return NextResponse.json({ error: "Machine not found" }, { status: 404 });
}

/** The 404 a note route answers for an id that is not the caller's. */
export function noteNotFound(): NextResponse {
  return NextResponse.json({ error: "Note not found" }, { status: 404 });
}
