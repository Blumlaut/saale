import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { mcpWriteResponse } from "@/lib/mcp/route-response";
import { deleteMcpServer, updateMcpServer, userMcpServers } from "@/lib/mcp/store";

/**
 * PATCH /api/mcp/servers/:serverId. update a server.
 *
 * An omitted field keeps its current value; `token: ""` clears the stored
 * token, any other string replaces it.
 */
export const PATCH = withSession<{ serverId: string }>(
  async ({ request, userId, params: { serverId } }) =>
    mcpWriteResponse(
      await updateMcpServer(userMcpServers(userId), serverId, await request.json()),
      { withOAuth: true },
    ),
);

/**
 * DELETE /api/mcp/servers/:serverId. remove a server.
 */
export const DELETE = withSession<{ serverId: string }>(
  async ({ userId, params: { serverId } }) => {
    const deleted = await deleteMcpServer(userMcpServers(userId), serverId);
    if (!deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });

    return NextResponse.json({ ok: true });
  },
);
