import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { mcpWriteResponse } from "@/lib/mcp/route-response";
import { deleteMcpServer, INSTANCE_MCP_SERVERS, updateMcpServer } from "@/lib/mcp/store";

type Params = { params: Promise<{ serverId: string }> };

/** Authorize the admin and resolve the server the route addresses. */
async function requireSharedServer({ params }: Params) {
  const authResult = await requirePermission("admin", "settings");
  if (!authResult.ok) return authResult;
  const { serverId } = await params;
  return { ok: true as const, serverId };
}

/** PATCH /api/admin/shared-mcp-servers/:serverId. update a server every account gets. */
export async function PATCH(request: NextRequest, params: Params) {
  const addressed = await requireSharedServer(params);
  if (!addressed.ok) return addressed.response;

  return mcpWriteResponse(
    await updateMcpServer(INSTANCE_MCP_SERVERS, addressed.serverId, await request.json()),
  );
}

/** DELETE /api/admin/shared-mcp-servers/:serverId. remove a shared server. */
export async function DELETE(_request: NextRequest, params: Params) {
  const addressed = await requireSharedServer(params);
  if (!addressed.ok) return addressed.response;

  const deleted = await deleteMcpServer(INSTANCE_MCP_SERVERS, addressed.serverId);
  if (!deleted) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({ ok: true });
}
