import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { startMcpOAuthSignIn } from "@/lib/mcp/oauth";
import { mcpSignInFailureResponse, requireOwnedMcpServer } from "@/lib/mcp/route-response";
import { getRequestPublicUrl } from "@/lib/public-url";
import { evictUserSessions } from "@/lib/pi/agent-pool";

/**
 * POST /api/mcp/servers/:serverId/oauth/start. begin an OAuth sign-in.
 *
 * Returns the URL the user's browser must open, or `succeeded` when the stored
 * refresh token was still good and no browser is needed.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId } = await params;
  const owned = await requireOwnedMcpServer(serverId);
  if (!owned.ok) return owned.response;
  const { server, userId } = owned;

  // A command authenticates with the account's own variables; there is no
  // endpoint a browser sign-in could issue a token for.
  if (!server.url) {
    return NextResponse.json(
      { error: "This server runs a command, so it has no sign-in to start." },
      { status: 400 },
    );
  }

  try {
    const result = await startMcpOAuthSignIn(
      {
        id: server.id,
        userId,
        name: server.name,
        url: server.url,
      },
      { baseUrl: getRequestPublicUrl(request) },
    );

    // New credentials change what a pooled session authenticates with.
    if (result.status === "succeeded") await evictUserSessions(userId);

    return NextResponse.json(result);
  } catch (err) {
    return mcpSignInFailureResponse(err, `start the MCP OAuth sign-in for server ${serverId}`);
  }
}
