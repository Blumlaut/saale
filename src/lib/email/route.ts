/**
 * Plumbing shared by the email API routes: confirming the caller owns the
 * account the URL names before the route body runs.
 */

import type { NextRequest } from "next/server";
import type { EmailAccount } from "@prisma/client";
import { requireAccountOwner } from "@/lib/auth";

interface EmailAccountContext<P> {
  request: NextRequest;
  params: P;
  accountId: string;
  account: EmailAccount;
}

/** Run an email account route after proving the caller owns the one in the URL. */
export function withAccountOwner<P extends { accountId: string } = { accountId: string }>(
  handler: (context: EmailAccountContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const authResult = await requireAccountOwner(params.accountId);
    if (!authResult.ok) return authResult.response;

    return handler({ request, params, accountId: params.accountId, account: authResult.account });
  };
}
