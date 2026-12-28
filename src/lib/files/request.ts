/**
 * Route plumbing for the file endpoints.
 *
 * Every file route starts the same way: a session, a target token turned into a
 * provider, a requested path resolved and confined to that provider's root, and
 * an error taxonomy translated into statuses. All of it lives here so a route
 * body is only ever about the one thing it does.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import {
  FileConflictError,
  FileLimitError,
  FileModifiedError,
  FileNotFoundError,
  FilePathEscapeError,
  FileTargetError,
  FileUploadError,
  WorkspaceUnavailableError,
} from "./errors";
import { isSafeEntryName, resolveWithinRoot } from "./paths";
import { parseFileTargetToken } from "./target-tokens";
import { openFileTarget, type OpenedFileTarget } from "./targets";

/** The workspace this request is about, or the response that refuses it. */
export async function openRequestTarget(
  request: NextRequest,
): Promise<{ ok: true; opened: OpenedFileTarget } | { ok: false; response: NextResponse }> {
  const session = await requireSession();
  if (!session.ok) return { ok: false, response: session.response };

  const parsed = parseFileTargetToken(request.nextUrl.searchParams.get("target"));
  if (!parsed) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unknown file target" }, { status: 400 }),
    };
  }

  return { ok: true, opened: await openFileTarget(session.user.id, parsed) };
}

/**
 * Resolve a caller-supplied path against an opened target.
 *
 * Empty, missing and `/` all mean the workspace root. that is how a browser
 * opens, and "the root" of a workspace is not the root of the filesystem, which
 * stays refused.
 */
export function resolveRequestPath(opened: OpenedFileTarget, requested: string | null): string {
  const fallback = opened.defaultPath ?? opened.info.root;
  let path = requested && requested !== "/" ? requested : fallback;
  if (opened.defaultPath && path === opened.info.root) path = opened.defaultPath;
  return requireTargetPath(opened, path);
}

/**
 * Resolve a path into any of the opened target's allowed roots.
 *
 * A relative path is workspace-relative, the same as for an unconfined target.
 * An absolute path is checked against every folder the target may reach.
 */
export function requireTargetPath(opened: OpenedFileTarget, path: string): string {
  const roots = opened.allowedRoots?.length ? opened.allowedRoots : [opened.info.root];
  if (path.startsWith("/")) {
    for (const root of roots) {
      const resolved = resolveWithinRoot(root, path);
      if (resolved.inside) return resolved.path;
    }
    throw new FilePathEscapeError(path);
  }
  const absolute = resolveWithinRoot(opened.info.root, path);
  if (!absolute.inside) throw new FilePathEscapeError(path);
  for (const root of roots) {
    const resolved = resolveWithinRoot(root, absolute.path);
    if (resolved.inside) return resolved.path;
  }
  throw new FilePathEscapeError(path);
}

/** Whether a resolved path is one of the target's own roots. */
export function isTargetRoot(opened: OpenedFileTarget, path: string): boolean {
  const roots = opened.allowedRoots?.length ? opened.allowedRoots : [opened.info.root];
  const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return roots.some((root) => {
    const base = root.length > 1 ? root.replace(/\/+$/, "") : root;
    return normalized === base;
  });
}

/** A child of `dir` named `name`, refusing a name that is not one path segment. */
export function childPath(dir: string, name: string): string {
  if (!isSafeEntryName(name)) throw new FilePathEscapeError(name);
  return `${dir === "/" ? "" : dir}/${name}`;
}

/**
 * The path of a new entry inside the directory a request names, refusing a name
 * that is already taken.
 */
export async function newEntryPath(
  opened: OpenedFileTarget,
  parent: string | null,
  name: string,
): Promise<string> {
  const path = childPath(resolveRequestPath(opened, parent), name);

  // Replacing something an agent may be working in is not this endpoint's job;
  // a name that is taken is a conflict the user can see.
  if (await opened.provider.stat(path)) throw new FileConflictError([name]);

  return path;
}

/** Map a thrown file error onto a status. */
export function fileErrorResponse(err: unknown, context: string): NextResponse {
  if (err instanceof FilePathEscapeError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof FileNotFoundError) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (err instanceof FileModifiedError) {
    // `code` lets the client tell this apart from a name conflict, which it
    // answers by offering an overwrite.
    return NextResponse.json({ error: err.message, code: "modified" }, { status: 409 });
  }
  if (err instanceof FileConflictError) {
    return NextResponse.json({ error: err.message, conflicts: err.conflicts }, { status: 409 });
  }
  if (err instanceof FileLimitError) {
    return NextResponse.json({ error: err.message }, { status: 413 });
  }
  if (err instanceof FileUploadError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof FileTargetError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof WorkspaceUnavailableError) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }

  console.error(`${context}:`, err);
  return NextResponse.json({ error: "File request failed" }, { status: 500 });
}
