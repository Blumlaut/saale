import { NextResponse } from "next/server";
import {
  clearMcpOAuthCredential,
  clearMcpOAuthFlow,
  hasMcpOAuthCredential,
  readMcpOAuthFlow,
} from "@/lib/mcp/oauth";
import { withOwnedMcpServer } from "@/lib/mcp/route";
import { evictUserSessions } from "@/lib/pi/agent-pool";

/** Status a server with no sign-in in progress reports. */
const IDLE = "idle";

/**
 * GET /api/mcp/servers/:serverId/oauth. the state of this server's sign-in,
 * which the settings sheet polls while the user is in the browser.
 */
export const GET = withOwnedMcpServer<{ serverId: string }>(async ({ serverId, userId }) => {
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
});

/**
 * DELETE /api/mcp/servers/:serverId/oauth. sign out. Drops the stored
 * credentials and the browser state, so the next connection asks for a fresh
 * sign-in.
 */
export const DELETE = withOwnedMcpServer<{ serverId: string }>(async ({ serverId, userId }) => {
  await clearMcpOAuthCredential(userId, serverId);
  await clearMcpOAuthFlow(serverId);
  await evictUserSessions(userId);

  return NextResponse.json({ ok: true });
});
