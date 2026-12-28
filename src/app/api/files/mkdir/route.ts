import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/api-body";
import { fileErrorResponse, newEntryPath, openRequestTarget } from "@/lib/files/request";
import { createDirectorySchema } from "@/lib/files/schema";

/** POST /api/files/mkdir?target=. a new folder inside the current directory. */
export async function POST(request: NextRequest) {
  try {
    const target = await openRequestTarget(request);
    if (!target.ok) return target.response;

    const body = await readJsonBody(request, createDirectorySchema);
    if (!body.ok) return body.response;

    const path = await newEntryPath(target.opened, body.data.path, body.data.name);

    await target.opened.provider.createDirectory(path);
    return NextResponse.json({ path });
  } catch (err) {
    return fileErrorResponse(err, "POST /api/files/mkdir");
  }
}
