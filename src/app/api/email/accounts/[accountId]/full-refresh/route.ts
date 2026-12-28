import { withAccountOwner } from "@/lib/email/route";
import { emailSyncResponse } from "@/lib/email/route-response";
import { refreshEmailAccount } from "@/lib/email/sync";

/**
 * POST /api/email/accounts/:accountId/full-refresh. Delete all synced messages and resync from scratch
 */
export const POST = withAccountOwner<{ accountId: string }>(async ({ accountId }) =>
  emailSyncResponse(() => refreshEmailAccount(accountId)),
);
