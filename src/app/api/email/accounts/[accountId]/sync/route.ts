import { prisma } from "@/lib/db";
import { withAccountOwner } from "@/lib/email/route";
import { emailSyncResponse } from "@/lib/email/route-response";
import { syncEmailAccount } from "@/lib/email/sync";

/**
 * POST /api/email/accounts/:accountId/sync. Trigger manual sync
 * Query params: full=true to force a full sync (ignore lastSyncedAt)
 */
export const POST = withAccountOwner<{ accountId: string }>(
  async ({ request, accountId, account }) => {
    // Support ?full=true to force a full sync
    const url = new URL(request.url);
    const forceFull = url.searchParams.get("full") === "true";
    if (forceFull && account.lastSyncedAt) {
      await prisma.emailAccount.update({
        where: { id: accountId },
        data: { lastSyncedAt: null },
      });
    }

    return emailSyncResponse(() => syncEmailAccount(accountId));
  },
);
