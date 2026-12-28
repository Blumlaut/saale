import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/api-body";
import { FileConflictError, FileNotFoundError, FilePathEscapeError } from "@/lib/files/errors";
import { baseName } from "@/lib/files/paths";
import {
  childPath,
  fileErrorResponse,
  openRequestTarget,
  isTargetRoot,
  resolveRequestPath,
} from "@/lib/files/request";
import { moveEntrySchema } from "@/lib/files/schema";

/**
 * POST /api/files/move?target=. put an entry into another folder.
 *
 * The name stays, so the destination is the folder plus the entry's own last
 * segment: a move never renames, and a rename stays the route that does. A folder
 * cannot land in itself or in anything it holds, and the workspace root is never
 * the entry that moves.
 */
export async function POST(request: NextRequest) {
  try {
    const target = await openRequestTarget(request);
    if (!target.ok) return target.response;

    const body = await readJsonBody(request, moveEntrySchema);
    if (!body.ok) return body.response;

    const provider = target.opened.provider;
    const path = resolveRequestPath(target.opened, body.data.path);
    if (isTargetRoot(target.opened, path)) throw new FilePathEscapeError(path);

    const dir = resolveRequestPath(target.opened, body.data.dir);
    if (dir === path || dir.startsWith(`${path}/`)) throw new FilePathEscapeError(dir);

    const name = baseName(path);
    const destination = childPath(dir, name);
    if (destination === path) return NextResponse.json({ path });

    const folder = await provider.stat(dir);
    if (folder?.kind !== "directory") throw new FileNotFoundError(dir);
    if (await provider.stat(destination)) throw new FileConflictError([name]);

    await provider.rename(path, destination);
    return NextResponse.json({ path: destination });
  } catch (err) {
    return fileErrorResponse(err, "POST /api/files/move");
  }
}
