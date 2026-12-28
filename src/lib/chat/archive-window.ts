/**
 * The instance's retention window, as the settings API and the sweep read it.
 *
 * Server-only: a settings page learns it through `/api/settings`, which hands
 * the account its own row plus this value.
 */

import { readAdminColumn } from "@/lib/settings/admin-column";

/**
 * Days an archived chat is kept on this instance. 0 leaves the window to each
 * account, and the account's own 0 keeps its archived chats forever.
 */
export async function readInstanceRetentionDays(): Promise<number> {
  return readAdminColumn("archivedRetentionDays", 0);
}
