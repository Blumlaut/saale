import { publishSessionNotice } from "@/lib/pi/session-events";

/** Tell every open stream that the conversation changed, so other viewers reload it. */
export async function notifyMessagesChanged(sessionId: string): Promise<void> {
  try {
    await publishSessionNotice(sessionId, "messages_changed", {});
  } catch (err) {
    console.error(`Failed to publish messages_changed for session ${sessionId}:`, err);
  }
}
