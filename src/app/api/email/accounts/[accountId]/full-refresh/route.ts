import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireAccountOwner, sanitizeError } from "@/lib/auth";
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

  try {
    const result = await refreshEmailAccount(accountId);
    return NextResponse.json({
      synced: true,
      newMessages: result.newMessages,
      updatedMessages: result.updatedMessages,
      errors: result.errors,
    });
  } catch (err) {
    return NextResponse.json(
      {
        synced: false,
        error: sanitizeError(err),
      },
      { status: 500 },
    );
  }
}
