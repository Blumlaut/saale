/**
 * The phone's side of a chat run started from Telegram.
 *
 * A run's tool approvals and a plugin's dialogs both block it, and a chat
 * driven from Telegram has nobody at the browser. Both land in the user's
 * Telegram chat, and both clear when either surface answers them, so the run
 * only ever waits on what the bus still says is open.
 *
 * `routed-run.ts` opens this for the run a Telegram message starts. A web
 * chat's own run answers its approvals and dialogs in the browser.
 */

import { subscribeSessionEvents } from "@/lib/pi/session-events";
import type {
  ApprovalPayload,
  ApprovalRequest,
  ApprovalResolutionData,
} from "@/lib/pi/tool-approval-gate";
import type { PluginUiPayload } from "@/lib/plugin-ui/requests";
import { createApprovalCardTracker } from "./approval-cards";
import { deleteTelegramApprovalMessage, sendTelegramApprovalRequest } from "./approval";
import { clearTelegramPluginDialog, notifyTelegramPluginUi } from "./plugin-dialogs";

/** A run's approvals and dialogs on the user's phone. */
export interface TelegramRunChannel {
  /** Stop watching the run and clear what is still on screen. */
  stop: () => void;
}

export async function createTelegramRunChannel(params: {
  userId: string;
  encryptedToken: string;
  sessionId: string;
}): Promise<TelegramRunChannel> {
  const { userId, encryptedToken, sessionId } = params;

  const cards = createApprovalCardTracker((cardId) =>
    deleteTelegramApprovalMessage(encryptedToken, cardId),
  );
  /** Request ids whose dialog is on the phone. */
  const dialogs = new Set<string>();
  let closed = false;

  const unsubscribe = await subscribeSessionEvents(sessionId, (evt) => {
    switch (evt.event) {
      case "tool_approval_request": {
        const payload = evt.data as ApprovalPayload | undefined;
        if (!payload?.toolCallId) return;

        // A subagent's card reaches this chat's channel too, and it is answered
        // for the child's session.
        sendTelegramApprovalRequest(
          userId,
          approvalRequestFrom(userId, payload.sessionId ?? sessionId, payload),
        )
          .then((cardId) => {
            if (!cardId) return;
            // A card that lands after the run ended would sit there for the rest
            // of its 5 minutes and approve nothing.
            if (closed) {
              return deleteTelegramApprovalMessage(encryptedToken, cardId).catch((err) => {
                console.error("Failed to delete a late Telegram approval card:", err);
              });
            }
            cards.track(payload.toolCallId, cardId);
          })
          .catch((err) => {
            console.error("Failed to send a Telegram approval card:", err);
          });
        return;
      }

      case "tool_approval_resolved": {
        const data = evt.data as ApprovalResolutionData | undefined;
        if (data?.toolCallId) cards.onResolved(data.toolCallId);
        return;
      }

      case "plugin_ui_request": {
        const request = evt.data as PluginUiPayload | undefined;
        if (!request?.id) return;

        notifyTelegramPluginUi(request, { userId, sessionId })
          .then(() => {
            if (closed) return clearTelegramPluginDialog(sessionId, request.id);
            dialogs.add(request.id);
          })
          .catch((err) => {
            console.error("Failed to send a plugin dialog to Telegram:", err);
          });
        return;
      }

      case "plugin_ui_resolved": {
        const data = evt.data as { id?: string } | undefined;
        if (!data?.id) return;
        dialogs.delete(data.id);
        void clearTelegramPluginDialog(sessionId, data.id);
        return;
      }

      default:
        return;
    }
  }).catch((err) => {
    console.error(`Failed to watch chat ${sessionId} on Telegram:`, err);
    return undefined;
  });

  return {
    stop: () => {
      closed = true;
      unsubscribe?.();
      cards.flush();
      for (const id of dialogs) void clearTelegramPluginDialog(sessionId, id);
      dialogs.clear();
    },
  };
}

/** The bus payload back into the request the card is rendered from. */
function approvalRequestFrom(
  userId: string,
  sessionId: string,
  payload: ApprovalPayload,
): ApprovalRequest {
  return {
    toolCallId: payload.toolCallId,
    toolName: payload.toolName,
    sessionId,
    userId,
    args: payload.args,
    summary: payload.summary,
    ...(payload.batch ? { batch: payload.batch } : {}),
    createdAt: Date.now(),
    expiresAt: Date.parse(payload.expiresAt),
  };
}
