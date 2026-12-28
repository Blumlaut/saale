import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { resolveChatAccess, resolveProjectAccess } from "@/lib/cowork/access";
import { contentEtag, matchesEtag, streamedFileResponse } from "@/lib/files/http";
import { projectRoots } from "@/lib/files/targets";
import { sessionArtifactPaths } from "@/lib/chat/session-artifacts";
import { readWorkspaceFile, resolveWorkspaceFile } from "@/lib/files/workspace-file";
import { FileNotFoundError, FilePathEscapeError } from "@/lib/files/errors";
import type { FileEntry } from "@/lib/files/types";
import { userWorkspacePath } from "@/lib/sandbox/workspace";

/**
 * GET /api/chat/workspace-files?file=relative/path[&session=chatId][&download=1]
 *
 * Serve a file from a chat's workspace.
 * Used by the show_file tool's FileCard component for on-demand file delivery.
 *
 * Inline by default (images preview in the card); `download=1` marks the
 * response as an attachment so the browser's own download machinery saves it.
 * The bytes come from the workspace directory, the same file the agent's tools
 * read, so a path an agent printed here resolves to what it printed.
 *
 * `stat=1` answers with the row a file browser renders instead of the bytes, so
 * a panel can open a path the agent named without listing its folder first.
 *
 * A download is streamed rather than read: the shared-file ceiling in
 * `readWorkspaceFile` is what a chat channel can deliver, and it has no business
 * refusing a file the browser can save by itself.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const searchParams = request.nextUrl.searchParams;
  const fileParam = searchParams.get("file");

  if (!fileParam) {
    return new NextResponse("Missing 'file' query parameter", { status: 400 });
  }

  const viewerId = authResult.user.id;

  try {
    // `session` is the chat that shared the file: its owner's workspace is where
    // the bytes live and its worktree is where the agent's relative paths point.
    const session = searchParams.get("session");
    let userId = viewerId;
    let roots: readonly string[] | undefined;
    if (session) {
      const access = await resolveChatAccess(viewerId, session);
      if (!access) return new NextResponse("Not found", { status: 404 });
      userId = access.ownerId;
      // A member of a shared project reads that project's folders, nothing else
      // in the owner's workspace.
      if (!access.isOwner && access.projectId) {
        const project = await resolveProjectAccess(viewerId, access.projectId);
        if (!project) return new NextResponse("Not found", { status: 404 });
        const ownerRoot = userWorkspacePath(access.ownerId);
        roots = [
          ...projectRoots(ownerRoot, project.project.slug),
          ...(await sessionArtifactPaths(access.ownerId, ownerRoot, session)),
        ];
      }
    }
    const options = { ...(session ? { session } : {}), ...(roots ? { roots } : {}) };

    if (searchParams.get("stat") === "1") {
      const file = await resolveWorkspaceFile(userId, fileParam, options);
      const entry: FileEntry = {
        name: file.fileName,
        path: file.path,
        kind: "file",
        size: file.size,
        modified: file.modified,
        writable: file.writable,
      };
      // The root as well, so the client can show the path as the agent's tools
      // see it rather than the absolute one the provider holds.
      return NextResponse.json({ entry, root: file.provider.root });
    }

    if (searchParams.get("download") === "1") {
      const file = await resolveWorkspaceFile(userId, fileParam, options);
      return streamedFileResponse(request, {
        stream: await file.provider.openReadStream(file.path),
        name: file.fileName,
        mimeType: file.mimeType,
        size: file.size,
        modified: file.modified,
        download: true,
      });
    }

    const file = await readWorkspaceFile(userId, fileParam, options);
    return serveBuffer(request, file.buffer, file.mimeType);
  } catch (err) {
    if (err instanceof FileNotFoundError) {
      return new NextResponse("File not found", { status: 404 });
    }
    if (err instanceof FilePathEscapeError) {
      return new NextResponse("Access denied", { status: 403 });
    }
    throw err;
  }
}

/**
 * Serve bytes from a workspace file.
 *
 * A workspace file is mutable but its URL is not. the path is the whole
 * identity, so an agent that rewrites `report.pdf` produces the exact same
 * request the browser already has cached. The response is therefore keyed by
 * content (ETag) and must be revalidated (`no-cache`): without that, clicking
 * Download replays whatever bytes were fetched first, and the user gets the
 * pre-edit file no matter how many times they share the new one.
 */
function serveBuffer(
  request: NextRequest,
  buffer: Uint8Array<ArrayBuffer>,
  mimeType: string,
): NextResponse {
  const etag = contentEtag(buffer);
  if (matchesEtag(request.headers.get("if-none-match"), etag)) {
    return new NextResponse(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": "private, no-cache" },
    });
  }

  return new NextResponse(buffer, {
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(buffer.length),
      "Cache-Control": "private, no-cache",
      ETag: etag,
    },
  });
}
