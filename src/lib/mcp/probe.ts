/**
 * Connection check for a configured MCP server.
 *
 * The settings page uses this to answer "does it work?" before the user relies
 * on it in a chat: it performs the same streamable HTTP handshake Pi does and
 * reports the tools the server offers.
 */

import type { AuthProvider } from "@earendil-works/pi-mcp";
import { McpAuthRequiredError, McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";

/** Handshake and tool listing must not hang a settings request. */
const PROBE_TIMEOUT_MS = 15_000;

/** What a successful probe reports about the server. */
export interface McpProbeResult {
  serverName: string | null;
  serverVersion: string | null;
  instructions: string | null;
  tools: { name: string; description: string | null }[];
}

/** Saale's client identity during the MCP handshake. */
export const MCP_CLIENT_INFO = { name: "saale", version: "1" };

/**
 * Whether a failed probe means "this server wants an OAuth sign-in" rather than
 * a broken token or endpoint. The caller uses it to offer the sign-in button.
 */
export function isMcpOAuthRequired(err: unknown): boolean {
  return err instanceof McpOAuthAuthorizationRequiredError || isOAuthChallenge(err);
}

/**
 * One-line, printable message for a failed probe (invalid URL, auth, transport),
 * in words that point at what to change.
 */
export function describeProbeError(err: unknown, options: { tokenSent?: boolean } = {}): string {
  if (err instanceof Error) {
    if (isMcpOAuthRequired(err)) {
      // A token this server still refuses is the user's own credential, not a
      // missing sign-in: offering OAuth here would send them in circles.
      return options.tokenSent
        ? "The server rejected this token (HTTP 401). Check that it is the credential this endpoint wants, and that it has not expired."
        : "This server asks clients to sign in with OAuth. Use Sign in to connect it.";
    }

    // The MCP client wraps HTTP failures; the status is the actionable part.
    const status = (err as { status?: unknown }).status;
    const body = (err as { body?: unknown }).body;
    if (typeof status === "number") {
      if (status === 404 || status === 405) {
        return `This address is not an MCP endpoint (HTTP ${status}). Check the URL: it usually ends in /mcp.`;
      }
      if (typeof body === "string" && body.trimStart().startsWith("<")) {
        return `The address answered with a web page instead of an MCP response (HTTP ${status}).`;
      }
      return `${err.message} (HTTP ${status})`;
    }
    return err.message;
  }
  return String(err);
}

/**
 * Whether a 401 points at OAuth rather than a bad token: an RFC 9728 bearer
 * challenge advertising the resource's metadata. Such a server has no token to
 * mistype, so "check your token" would send the user the wrong way.
 */
function isOAuthChallenge(err: unknown): boolean {
  return (
    err instanceof McpAuthRequiredError &&
    /bearer/i.test(err.wwwAuthenticate ?? "") &&
    /resource_metadata=/i.test(err.wwwAuthenticate ?? "")
  );
}

/**
 * Ask a connected client what it offers, in the shape the settings page reads.
 */
export async function describeConnectedClient(client: McpClient): Promise<McpProbeResult> {
  const tools = await client.listTools();
  return {
    serverName: client.serverInfo?.name ?? null,
    serverVersion: client.serverInfo?.version ?? null,
    instructions: client.instructions ?? null,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? null,
    })),
  };
}

/**
 * Connect to an MCP server and list what it offers.
 *
 * `authProvider` carries a stored OAuth sign-in for a server that has one;
 * `token` is a bearer token the user supplied. Throws when the server cannot be
 * reached, rejects the credentials, or requires an OAuth sign-in Saale cannot
 * complete without the user.
 */
export async function probeMcpServer(options: {
  url: string;
  token?: string | null;
  authProvider?: AuthProvider;
}): Promise<McpProbeResult> {
  const client = new McpClient({ ...MCP_CLIENT_INFO, requestTimeoutMs: PROBE_TIMEOUT_MS });
  const transport = new StreamableHttpTransport({
    url: options.url,
    ...(options.token ? { headers: { Authorization: `Bearer ${options.token}` } } : {}),
    ...(options.authProvider ? { authProvider: options.authProvider } : {}),
    // No long-lived server-to-client stream for a one-shot check, and no
    // retries: a probe either works now or reports why it did not.
    openGetStream: false,
    reconnect: { maxRetries: 0 },
  });

  try {
    await client.connect(transport);
    return await describeConnectedClient(client);
  } finally {
    await client.close().catch((err) => {
      console.error("Failed to close the MCP probe connection:", err);
    });
  }
}
