import type { PluginDialogData } from "./types";

/**
 * The plugin dialogs waiting in a chat, as the client holds them.
 *
 * Three sources feed this queue: the live bus, the server's snapshot on every
 * (re)connect, and the poll that covers a chat whose stream is idle. Each one
 * has to leave the array alone when nothing changed, or every reconnect
 * re-renders the card.
 */

/** Add a dialog that is not queued yet. */
export function withDialog(
  queue: PluginDialogData[],
  dialog: PluginDialogData,
): PluginDialogData[] {
  return queue.some((queued) => queued.id === dialog.id) ? queue : [...queue, dialog];
}

/** Drop a dialog that was answered, cancelled or expired. */
export function withoutDialog(queue: PluginDialogData[], id: string): PluginDialogData[] {
  return queue.some((queued) => queued.id === id)
    ? queue.filter((queued) => queued.id !== id)
    : queue;
}

/** Replace the queue with the server's list, keeping the array when it matches. */
export function withDialogQueue(
  queue: PluginDialogData[],
  next: PluginDialogData[],
): PluginDialogData[] {
  const same =
    queue.length === next.length && queue.every((dialog, index) => dialog.id === next[index]?.id);
  return same ? queue : next;
}
