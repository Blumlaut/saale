/**
 * The discovery helpers a script gets when Saale builds its own sandbox.
 *
 * A chat's scripts run under Pi's `codemode` extension, which registers
 * `api()`, `searchTools()`, `describeTool()` and `describeNamespace()` itself. A
 * watcher runs in Saale's own sandbox (`watchers/runner.ts`), with no agent loop
 * behind it, so the same four helpers have to be provided here. They answer
 * from Pi's own code, over a catalog built from Saale's tools, so a script moved
 * from a conversation to a watcher sees one surface and Pi's ranking, spellings
 * and lookup rules are never kept in step by hand.
 */

import {
  renderToolSample,
  type CodemodeJsonSchema,
  type CodemodeTool,
} from "@earendil-works/pi-codemode";
import {
  DISCOVERY_GLOBALS,
  discover,
  type DiscoveryCatalog,
  type DiscoveryNamespace,
  type DiscoveryTool,
} from "@earendil-works/pi-codemode/discovery";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

/** A tool the discovery helpers can find. A `ToolDefinition` satisfies this. */
export type DiscoverableTool = Pick<
  ToolDefinition,
  "name" | "description" | "namespace" | "promptGuidelines"
> & {
  /** The tool's parameter schema, searched for property names and descriptions. */
  parameters: unknown;
  outputSchema?: unknown;
};

/** What Pi's codemode says a tool resolves to when it declares no output schema. */
const TEXT_OUTPUT_SCHEMA: CodemodeJsonSchema = { type: "string" };

/**
 * One tool as Pi's chat catalog holds it: its declaration, with the prompt
 * guidelines a declared tool only gets in the system prompt. Pi builds the same
 * text in `toCodemodeDeclaration`, which it does not export.
 */
function catalogTool(tool: DiscoverableTool): DiscoveryTool {
  const bullets = (tool.promptGuidelines ?? []).flatMap((guideline) =>
    guideline.trim() ? [`- ${guideline.trim()}`] : [],
  );
  return {
    name: tool.name,
    description:
      bullets.length > 0 ? `${tool.description.trim()}\n\n${bullets.join("\n")}` : tool.description,
    inputSchema: (tool.parameters ?? {}) as CodemodeJsonSchema,
    outputSchema: (tool.outputSchema as CodemodeJsonSchema | undefined) ?? TEXT_OUTPUT_SCHEMA,
    ...(tool.namespace ? { namespace: tool.namespace.name } : {}),
  };
}

/** The catalog the helpers answer from: the tools a script can call and their namespaces. */
export function discoveryCatalog(tools: readonly DiscoverableTool[]): DiscoveryCatalog {
  const namespaces = new Map<string, DiscoveryNamespace>();
  for (const tool of tools) {
    const namespace = tool.namespace;
    if (!namespace || namespaces.has(namespace.name)) continue;
    namespaces.set(namespace.name, {
      name: namespace.name,
      ...(namespace.description ? { description: namespace.description } : {}),
      ...(namespace.instructions ? { instructions: namespace.instructions } : {}),
      ...(namespace.aliases ? { aliases: namespace.aliases } : {}),
    });
  }
  return { tools: tools.map(catalogTool), namespaces: [...namespaces.values()] };
}

/** The description a script sees for a tool: its own words plus the declaration it calls it by. */
export function toolSample(tool: DiscoverableTool): string {
  return renderToolSample(catalogTool(tool));
}

/**
 * `api()`, `searchTools()`, `describeTool()` and `describeNamespace()` over
 * `tools`, as sandbox globals: same names, arguments and results as the ones Pi
 * puts in a chat's codemode sandbox.
 */
export function createDiscoveryGlobals(tools: readonly DiscoverableTool[]): CodemodeTool[] {
  const catalog = discoveryCatalog(tools);
  return DISCOVERY_GLOBALS.map((name) => ({
    name,
    spread: true,
    execute: (args: unknown) => discover(catalog, name, args as readonly unknown[]),
  }));
}
