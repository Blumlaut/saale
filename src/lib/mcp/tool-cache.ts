/**
 * The tools a server last answered with, so the settings page can name them
 * without connecting again.
 *
 * A policy per MCP tool needs the tool names, and the names only exist in a
 * server's `tools/list` answer. The catalogue is a cache, not a record: a server
 * that has not been reached yet has none, and the settings page offers to look.
 */

import { createMcpToolName } from "@earendil-works/pi-mcp";

import type { McpToolSummary } from "@/lib/mcp/shared";
import { getRedis } from "@/lib/redis";

/** How long a catalogue is worth showing before it is looked up again. */
const TOOLS_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Bump it whenever a kept list can no longer be trusted to be the server's own. */
const TOOLS_KEY_VERSION = 2;

/** A stand-in tool name, so the prefix a server's tools share can be derived. */
const TOOL_NAME_SAMPLE = "tool";

function toolsKey(serverId: string): string {
  return `mcp-tools:v${TOOLS_KEY_VERSION}:${serverId}`;
}

/** What every tool of a server is named after, e.g. `mcp__home_assistant__`. */
function namePrefix(serverName: string): string {
  const sample = createMcpToolName(serverName, TOOL_NAME_SAMPLE, () => false);
  return sample.slice(0, sample.length - TOOL_NAME_SAMPLE.length);
}

/**
 * Remember a server's tool list from a successful connection.
 *
 * Names come from Pi's own helper, so a policy stored here is the name the
 * approval gate resolves. Two tools that sanitize to one name are told apart
 * the same way Pi does it.
 */
export async function cacheMcpTools(
  serverId: string,
  serverName: string,
  tools: readonly { name: string; description: string | null }[],
): Promise<void> {
  const taken = new Set<string>();
  const summary: McpToolSummary[] = tools.map((tool) => {
    const name = createMcpToolName(serverName, tool.name, (candidate) => taken.has(candidate));
    taken.add(name);
    return { name, label: tool.name, description: tool.description ?? null };
  });
  try {
    await getRedis().set(toolsKey(serverId), JSON.stringify(summary), "EX", TOOLS_TTL_SECONDS);
  } catch (err) {
    // The list only saves a connection; losing it costs a probe.
    console.error(`Failed to cache the tools of MCP server ${serverId}:`, err);
  }
}

/**
 * The cached tool list of a server, or null when it has not answered for this
 * one.
 *
 * A catalogue that names tools after another server belongs to a list kept from
 * an earlier setup of this row, so it is dropped rather than shown as this
 * server's tools.
 */
export async function readCachedMcpTools(server: {
  id: string;
  name: string;
}): Promise<McpToolSummary[] | null> {
  try {
    const raw = await getRedis().get(toolsKey(server.id));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const tools = parsed.filter((entry): entry is McpToolSummary => {
      if (!entry || typeof entry !== "object") return false;
      const tool = entry as Partial<McpToolSummary>;
      return typeof tool.name === "string" && typeof tool.label === "string";
    });
    const prefix = namePrefix(server.name);
    return tools.every((tool) => tool.name.startsWith(prefix)) ? tools : null;
  } catch (err) {
    console.error(`Failed to read the cached tools of MCP server ${server.id}:`, err);
    return null;
  }
}

/**
 * Forget a server's catalogue, for when what it answers with has changed: a new
 * endpoint, command or name makes the kept list a different server's.
 */
export async function clearCachedMcpTools(serverId: string): Promise<void> {
  try {
    await getRedis().del(toolsKey(serverId));
  } catch (err) {
    // The list is a cache and its own expiry takes it, so this costs a probe.
    console.error(`Failed to drop the cached tools of MCP server ${serverId}:`, err);
  }
}
