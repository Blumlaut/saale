import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  clearMcpOAuthCredential,
  clearMcpOAuthFlow,
  hasMcpOAuthCredential,
  readMcpOAuthFlow,
} from "@/lib/mcp/oauth";
import { requireOwnedMcpServer } from "@/lib/mcp/route-response";
import { evictUserSessions } from "@/lib/pi/agent-pool";

/** Status a server with no sign-in in progress reports. */
const IDLE = "idle";

/**
 * GET /api/mcp/servers/:serverId/oauth. the state of this server's sign-in,
 * which the settings sheet polls while the user is in the browser.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId } = await params;
  const owned = await requireOwnedMcpServer(serverId);
  if (!owned.ok) return owned.response;
  const { userId } = owned;

  const [flow, hasOAuth] = await Promise.all([
    readMcpOAuthFlow(userId, serverId),
    hasMcpOAuthCredential(userId, serverId),
  ]);

  return NextResponse.json({
    status: flow?.status ?? IDLE,
    error: flow?.error ?? null,
    authorizationUrl: flow?.authorizationUrl ?? null,
    manual: flow?.manual ?? false,
    hasOAuth,
  });
}

/**
 * DELETE /api/mcp/servers/:serverId/oauth. sign out. Drops the stored
 * credentials and the browser state, so the next connection asks for a fresh
 * sign-in.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId } = await params;
  const owned = await requireOwnedMcpServer(serverId);
  if (!owned.ok) return owned.response;
  const { userId } = owned;

  await clearMcpOAuthCredential(userId, serverId);
  await clearMcpOAuthFlow(serverId);
  await evictUserSessions(userId);

  return NextResponse.json({ ok: true });
}
