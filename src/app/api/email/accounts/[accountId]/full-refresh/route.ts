import type { NextRequest } from "next/server";
import { requireAccountOwner } from "@/lib/auth";
import { emailSyncResponse } from "@/lib/email/route-response";
import { refreshEmailAccount } from "@/lib/email/sync";

/**
 * POST /api/email/accounts/:accountId/full-refresh. Delete all synced messages and resync from scratch
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ accountId: string }> },
) {
  const { accountId } = await params;

  const authResult = await requireAccountOwner(accountId);
  if (!authResult.ok) return authResult.response;

  return emailSyncResponse(() => refreshEmailAccount(accountId));
}
