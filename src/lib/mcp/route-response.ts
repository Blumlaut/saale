/**
 * The HTTP answers the MCP server routes give.
 *
 * An admin's shared servers and an account's own servers differ only in the
 * owner they write to, so the response mapping is shared.
 */

import type { McpServer } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { describeMcpSignInError } from "@/lib/mcp/oauth-errors";
import { toMcpServerView } from "@/lib/mcp/shared";
import type { McpServerWrite } from "@/lib/mcp/store";

/** Answer a server write: its view, or the 404/error status it failed with. */
export function mcpWriteResponse(
  result: McpServerWrite | null,
  options: { created?: boolean; withOAuth?: boolean } = {},
): NextResponse {
  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  const server = options.withOAuth
    ? toMcpServerView(result.server, { hasOAuth: result.hasOAuth })
    : toMcpServerView(result.server);
  return NextResponse.json({ server }, options.created ? { status: 201 } : undefined);
}

/** An account's server for a `[serverId]` route, or the 404 to answer with. */
export async function ownedMcpServerResponse(
  serverId: string,
  userId: string,
): Promise<{ ok: true; server: McpServer } | { ok: false; response: NextResponse }> {
  const server = await prisma.mcpServer.findFirst({ where: { id: serverId, userId } });
  if (!server) {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  return { ok: true, server };
}

/** The signed-in user's server for a `[serverId]` route, or the 401/404 to answer with. */
export async function requireOwnedMcpServer(
  serverId: string,
): Promise<
  { ok: true; server: McpServer; userId: string } | { ok: false; response: NextResponse }
> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult;

  const found = await ownedMcpServerResponse(serverId, authResult.user.id);
  return found.ok ? { ok: true, server: found.server, userId: authResult.user.id } : found;
}

/**
 * Log a failed sign-in step and answer with the problem the user has to fix.
 * `what` names the step in the log line, e.g. "start the MCP OAuth sign-in".
 */
export function mcpSignInFailureResponse(err: unknown, what: string): NextResponse {
  console.error(`Failed to ${what}:`, err);
  const problem = describeMcpSignInError(err);
  return NextResponse.json({ error: problem.message }, { status: problem.status });
}
