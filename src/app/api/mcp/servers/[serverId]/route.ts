import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { mcpWriteResponse } from "@/lib/mcp/route-response";
import { deleteMcpServer, updateMcpServer, userMcpServers } from "@/lib/mcp/store";

/**
 * PATCH /api/mcp/servers/:serverId. update a server.
 *
 * An omitted field keeps its current value; `token: ""` clears the stored
 * token, any other string replaces it.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { serverId } = await params;
  return mcpWriteResponse(
    await updateMcpServer(userMcpServers(authResult.user.id), serverId, await request.json()),
    { withOAuth: true },
  );
}

/**
 * DELETE /api/mcp/servers/:serverId. remove a server.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const { serverId } = await params;
  const deleted = await deleteMcpServer(userMcpServers(authResult.user.id), serverId);
  if (!deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({ ok: true });
}
