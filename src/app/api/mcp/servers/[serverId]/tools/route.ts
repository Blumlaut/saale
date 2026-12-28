import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireOwnedMcpServer } from "@/lib/mcp/route-response";
import { readCachedMcpTools } from "@/lib/mcp/tool-cache";

/**
 * GET /api/mcp/servers/:serverId/tools. the tools a server last answered with.
 *
 * The approval policy of one MCP tool is stored against its name, so the
 * settings page has to know the names before it can offer them. `tools: null`
 * means nothing has been looked up yet; a test of the server fills the list.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId } = await params;
  const owned = await requireOwnedMcpServer(serverId);
  if (!owned.ok) return owned.response;

  return NextResponse.json({ tools: await readCachedMcpTools(owned.server) });
}
