import { patchJson } from "@/lib/http";
import { broadcastChatsChanged } from "@/lib/chat/session-events";

/**
 * Saves the signed-in viewer's pin and tells the other chat lists.
 *
 * Every list pins through this one call. Pin rows belong to the viewer, so one
 * account pinning a shared project chat never moves it for another.
 */
export async function saveChatPin(sessionId: string, pinned: boolean): Promise<void> {
  await patchJson(`/api/chat/sessions/${encodeURIComponent(sessionId)}`, { pinned });
  broadcastChatsChanged();
}
