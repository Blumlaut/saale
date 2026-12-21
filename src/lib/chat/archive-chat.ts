import { postJson } from "@/lib/http";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { refusalError } from "@/lib/coder/force-delete";

/** Answer of the archive endpoint: ids it moved or queued, ids it could not. */
export interface ArchiveChatsResponse {
  archived: string[];
  failed: Array<{ sessionId: string; error: string; code?: string }>;
}

/**
 * Move chats into the archive, or back out, and tell every list.
 *
 * Archiving answers once the chats are marked, and the server removes their
 * checkouts in the background. A chat holding work nobody else has comes back
 * as a failure carrying `worktree-kept`: the caller asks again with `force`
 * once the user agrees to lose it.
 */
export async function requestChatArchive(
  ids: readonly string[],
  options: { archived: boolean; force?: boolean },
): Promise<ArchiveChatsResponse> {
  const result = await postJson<ArchiveChatsResponse>(
    "/api/chat/sessions/archive",
    options.force
      ? { ids, archived: options.archived, force: true }
      : { ids, archived: options.archived },
  );
  broadcastChatsChanged();
  return result;
}

/** The error a refused archive reports, which the dialog turns into a retry. */
export function archiveFailure(failed: ArchiveChatsResponse["failed"]): Error {
  return refusalError(failed, "Could not archive the chat");
}
