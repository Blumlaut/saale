/**
 * Drop pooled sessions after a provider credential or endpoint changed.
 *
 * A model runtime holds a credential snapshot and baked-in provider settings
 * for as long as its chat session stays pooled. Signing a provider out, or
 * replacing its key, has to reach those runtimes now rather than at the next
 * idle eviction.
 */

import { evictAllSessions, evictUserSessions } from "@/lib/pi/agent-pool";

/** Rebuild the owner's pooled sessions (`null` owner is the global config). */
export async function evictProviderRuntimes(userId: string | null): Promise<void> {
  try {
    if (userId) await evictUserSessions(userId);
    else await evictAllSessions();
  } catch (err) {
    console.error(`Failed to evict pooled runtimes after a provider change:`, err);
  }
}
