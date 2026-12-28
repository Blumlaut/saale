/**
 * Plumbing shared by the MCP server API routes: confirming the caller owns the
 * server the URL names before the route body runs.
 */

import type { NextRequest } from "next/server";
import type { McpServer } from "@prisma/client";
import { requireOwnedMcpServer } from "@/lib/mcp/route-response";

interface McpServerContext<P> {
  request: NextRequest;
  params: P;
  serverId: string;
  userId: string;
  server: McpServer;
}

/** Run a server route after proving the caller owns the server in the URL. */
export function withOwnedMcpServer<P extends { serverId: string } = { serverId: string }>(
  handler: (context: McpServerContext<P>) => Response | Promise<Response>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const owned = await requireOwnedMcpServer(params.serverId);
    if (!owned.ok) return owned.response;

    return handler({
      request,
      params,
      serverId: params.serverId,
      userId: owned.userId,
      server: owned.server,
    });
  };
}
