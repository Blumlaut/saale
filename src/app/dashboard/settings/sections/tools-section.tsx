"use client";

import { useState, useCallback } from "react";
import Link from "next/link";
import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { Page } from "@/components/layout/page";
import { ToolCategoryRow } from "@/components/shared/tool-category-row";
import { ScopeSwitches, ToolScopeHeader } from "@/components/shared/tool-scopes";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Wrench, Info, ChevronDown, ChevronRight, Code2, Plug } from "lucide-react";
import { AutosavedPage } from "../components/save-state";
import { useUserSettings } from "../components/user-settings-provider";
import type { ToolExposureConfig } from "../types";
import type { ToolInfo, ToolPolicy } from "@/lib/pi/tool-infos";
import {
  DEFAULT_TOOL_EXPOSURE,
  isCategoryEnabled,
  resolveCategoryExposure,
  TOOL_EXPOSURES,
  type ToolCategoryKey,
  type ToolExposure,
} from "@/lib/pi/tool-categories";
import { useFeatures } from "@/components/providers/features-provider";
import { availableToolCategories } from "@/lib/permissions/tool-gating";
import { getToolsByCategory, getUncategorizedTools, getDefaultPolicy } from "@/lib/pi/tool-infos";
import { resolveChatToolConfig, resolveProjectToolConfig } from "@/lib/pi/tool-config";
import { useMcpServers, type McpServer } from "@/hooks/use-mcp-servers";
import { usePluginTools } from "@/hooks/use-plugin-tools";
import { McpApprovalRows } from "@/components/mcp/mcp-approval-rows";
import { withToolPolicy } from "@/components/mcp/mcp-policy";
import { TOOL_POLICY_LABELS } from "@/types/shared";
import { toast } from "sonner";
import type { McpToolPolicy } from "@/lib/mcp/shared";
import { SETTINGS_ROOT } from "@/lib/navigation/settings-nav";

/** Exposure option descriptions, for the selected value's hint line. */
const exposureDescriptions = Object.fromEntries(
  TOOL_EXPOSURES.map((option) => [option.value, option.description]),
) as Record<ToolExposure, string>;

export function ToolsSection() {
  const { settings, update, saveState } = useUserSettings();
  // A feature the account lacks takes its categories with it.
  const categories = availableToolCategories(useFeatures());
  const toolConfig = resolveChatToolConfig(null, settings?.defaultToolConfig);
  const coderToolConfig = resolveProjectToolConfig(settings?.coderToolConfig);
  const toolPolicies = (settings?.toolPolicies ?? {}) as Record<string, ToolPolicy>;
  const toolExposure = (settings?.toolExposure ?? {}) as ToolExposureConfig;
  const uncategorizedTools = getUncategorizedTools();
  const mcp = useMcpServers();
  const { tools: pluginTools } = usePluginTools();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggleExpanded = useCallback((key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleToggle = (key: string) => {
    if (!settings) return;
    // The stored config is sparse and can predate a category, so an absent key
    // means "at the registry default". flip that, not `undefined`.
    const updated = { ...toolConfig, [key]: !isCategoryEnabled(toolConfig, key) };
    update({ defaultToolConfig: updated });
  };

  /** A coder toggle, written to the same column shape as `defaultToolConfig`. */
  const handleCoderToggle = (key: string) => {
    if (!settings) return;
    const categoryKey = key as ToolCategoryKey;
    update({
      coderToolConfig: {
        ...coderToolConfig,
        [categoryKey]: !coderToolConfig[categoryKey],
      },
    });
  };

  /** A server's scope is its own row, so it saves on the click. */
  const handleMcpScopeChange = async (
    server: McpServer,
    patch: { chatEnabled?: boolean; coderEnabled?: boolean },
  ) => {
    try {
      await mcp.updateServer(server.id, patch);
    } catch (err) {
      console.error(`Failed to change the scope of MCP server "${server.name}":`, err);
    }
  };

  /** A server's approval policy is the default for every tool it contributes. */
  const handleMcpServerPolicy = async (server: McpServer, policy: McpToolPolicy) => {
    try {
      await mcp.updateServer(server.id, { toolPolicy: policy });
    } catch (err) {
      console.error(`Failed to change the approval of MCP server "${server.name}":`, err);
      toast.error((err as Error).message || "Failed to change the server's approval");
    }
  };

  /** A tool's own policy wins over its server's; clearing it falls back. */
  const handleMcpToolPolicy = (toolName: string, policy: ToolPolicy | null) => {
    if (!settings) return;
    update({ toolPolicies: withToolPolicy(toolPolicies, toolName, policy) });
  };

  /** Connect to a server so its tool names are known, then list them. */
  const handleMcpProbe = async (server: McpServer) => {
    const result = await mcp.testServer(server.id, { transport: server.transport });
    if (!result.success) throw new Error(result.error ?? "The server did not answer.");
  };

  const handlePolicyChange = (toolName: string, policy: ToolPolicy) => {
    if (!settings) return;
    update({ toolPolicies: { ...toolPolicies, [toolName]: policy } });
  };

  /** A plugin tool's own policy. Choosing its default clears the stored one. */
  const handlePluginPolicyChange = (toolName: string, policy: ToolPolicy) => {
    if (!settings) return;
    const view = pluginTools?.find((tool) => tool.name === toolName);
    const next: Record<string, ToolPolicy> = { ...toolPolicies };
    if (view && policy === view.defaultPolicy) {
      delete next[toolName];
    } else {
      next[toolName] = policy;
    }
    update({ toolPolicies: Object.keys(next).length > 0 ? next : null });
  };

  const handleExposureChange = (categoryKey: string, level: ToolExposure) => {
    if (!settings) return;
    // Each category's registry default is stored as absence, so the row only
    // holds categories the user actually changed.
    const next: ToolExposureConfig = { ...toolExposure };
    const key = categoryKey as keyof ToolExposureConfig;
    if (level === DEFAULT_TOOL_EXPOSURE[key]) {
      delete next[key];
    } else {
      next[key] = level;
    }
    update({ toolExposure: Object.keys(next).length > 0 ? next : null });
  };

  return (
    <Page className="gap-0">
      <AutosavedPage state={saveState}>
        <GlassPanel>
          <GlassPanelContent className="p-0">
            {/* Header */}
            <div className="px-4 pt-5 pb-4 md:px-6">
              <h3 className="flex items-center gap-2 text-lg font-medium">
                <Wrench className="h-5 w-5" />
                Tools
              </h3>
              <p className="text-muted-foreground mt-1 text-sm">
                Configure which tools are enabled, how they reach the model, and how they are
                approved.
              </p>
              <div className="bg-muted mt-3 flex items-start gap-2 rounded-xl border-0 px-4 py-3">
                <Info className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
                <p className="text-muted-foreground text-xs">
                  Chat is what a new conversation starts with, Projects what a new project chat
                  starts with. Expand a category to set how its tools reach the model and to approve
                  each tool. Always available means the model sees the tools on every message. Via
                  codemode hides them; the model writes a short script to call them. Search only
                  hides them until a tool search finds them. Allow runs automatically, Auto asks for
                  risky commands, Ask requires approval, Block never runs. MCP servers connect while
                  the MCP category is on, and their calls follow the approval setting of each
                  server.
                </p>
              </div>
            </div>

            <Separator />

            {/* One row per category, with a switch for each scope it applies to. */}
            <div className="px-4 py-4 md:px-6">
              <ToolScopeHeader />

              <div className="space-y-1">
                {categories.map((category, index) => {
                  const chatEnabled = isCategoryEnabled(toolConfig, category.key);
                  const coderEnabled = !!coderToolConfig[category.key];
                  const isExpanded = !!expanded[category.key];
                  const tools = getToolsByCategory(category.key);
                  const exposure = resolveCategoryExposure(toolExposure, category.key);

                  return (
                    <div key={category.key}>
                      {index > 0 && <Separator className="mx-2" />}

                      <ToolCategoryRow
                        category={category}
                        controls={
                          <ScopeSwitches
                            label={category.label}
                            chat={chatEnabled}
                            coder={coderEnabled}
                            onChatChange={() => handleToggle(category.key)}
                            onCoderChange={() => handleCoderToggle(category.key)}
                          />
                        }
                        trailing={
                          <button
                            type="button"
                            onClick={() => toggleExpanded(category.key)}
                            className="text-muted-foreground hover:text-foreground h-6 w-6 shrink-0"
                            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${category.label}`}
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        }
                      />

                      {/* Per-tool policies. collapsed when the category is off everywhere */}
                      {!chatEnabled && !coderEnabled && tools.length > 0 && (
                        <div className="pb-3 pl-7">
                          <button
                            type="button"
                            onClick={() => toggleExpanded(category.key)}
                            className="text-muted-foreground hover:text-foreground text-xs"
                          >
                            Show tool policies…
                          </button>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="pb-3 pl-7">
                          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                            <div className="min-w-0">
                              <Label className="text-sm">Availability</Label>
                              <p className="text-muted-foreground text-xs">
                                {exposureDescriptions[exposure]}
                              </p>
                            </div>
                            <Select
                              value={exposure}
                              onValueChange={(value) => {
                                if (value)
                                  handleExposureChange(category.key, value as ToolExposure);
                              }}
                            >
                              <SelectTrigger className="w-full shrink-0 sm:w-40">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent align="end">
                                {TOOL_EXPOSURES.map((option) => (
                                  <SelectItem key={option.value} value={option.value}>
                                    {option.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          {/* MCP has no catalog tools: the servers, and their own tools. */}
                          {category.key === "mcp" && (
                            <div className="mb-3">
                              {mcp.loading ? (
                                <p className="text-muted-foreground text-xs">Loading servers…</p>
                              ) : mcp.error ? (
                                <p className="text-destructive text-xs">{mcp.error}</p>
                              ) : mcp.servers.length === 0 ? (
                                <p className="text-muted-foreground text-xs">
                                  No servers yet. Add one under{" "}
                                  <Link
                                    href={`${SETTINGS_ROOT}/integrations`}
                                    className="text-foreground underline underline-offset-2"
                                  >
                                    Integrations
                                  </Link>
                                  .
                                </p>
                              ) : (
                                <McpApprovalRows
                                  servers={mcp.servers}
                                  toolPolicies={toolPolicies}
                                  loadTools={mcp.loadTools}
                                  probeServer={handleMcpProbe}
                                  onScopeChange={(server, patch) =>
                                    void handleMcpScopeChange(server, patch)
                                  }
                                  onServerPolicyChange={handleMcpServerPolicy}
                                  onToolPolicyChange={handleMcpToolPolicy}
                                />
                              )}
                            </div>
                          )}
                          <div className="space-y-1.5">
                            {tools.map((tool) => (
                              <PolicyRow
                                key={tool.name}
                                tool={tool}
                                policy={toolPolicies[tool.name] ?? getDefaultPolicy(tool.name)}
                                onChange={handlePolicyChange}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Tools no category owns: active whatever the switches above say, so
              they carry a policy and no toggle of their own. */}
            {uncategorizedTools.length > 0 && (
              <div className="px-4 pb-4 md:px-6">
                <Separator className="mx-2" />
                <div className="flex items-center gap-3 py-3">
                  <Code2 className="text-muted-foreground h-4 w-4 shrink-0" />
                  <div className="space-y-0.5">
                    <Label className="text-sm font-medium">Always active</Label>
                    <p className="text-muted-foreground text-xs">
                      Not tied to a category. active whenever the session can call tools
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 pl-7">
                  {uncategorizedTools.map((tool) => (
                    <PolicyRow
                      key={tool.name}
                      tool={tool}
                      policy={toolPolicies[tool.name] ?? getDefaultPolicy(tool.name)}
                      onChange={handlePolicyChange}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Tools the installed plugins register. Their approval default comes
                from the plugin settings; each tool can be changed here. */}
            {pluginTools && pluginTools.length > 0 && (
              <div className="px-4 pb-4 md:px-6">
                <Separator className="mx-2" />
                <div className="flex items-center gap-3 py-3">
                  <Plug className="text-muted-foreground h-4 w-4 shrink-0" />
                  <div className="space-y-0.5">
                    <Label className="text-sm font-medium">Plugins</Label>
                    <p className="text-muted-foreground text-xs">
                      Tools registered by the installed plugins. Each follows the approval setting
                      of its plugin unless you pick one here.
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 pl-7">
                  {pluginTools.map((tool) => (
                    <PolicyRow
                      key={tool.name}
                      tool={{
                        name: tool.name,
                        label: tool.name,
                        description: tool.description,
                        defaultPolicy: tool.defaultPolicy,
                      }}
                      policy={toolPolicies[tool.name] ?? tool.defaultPolicy}
                      onChange={handlePluginPolicyChange}
                      origin={tool.pluginName}
                    />
                  ))}
                </div>
              </div>
            )}
          </GlassPanelContent>
        </GlassPanel>
      </AutosavedPage>
    </Page>
  );
}

/**
 * One tool's approval policy.
 *
 * `Auto` is offered where it means something: the tools whose default policy is
 * `auto` are the ones whose gate decides from what the call does. a shell
 * command, or the tools a script reaches (see the policy docs in
 * `@/lib/pi/tool-infos`). A tool that already carries `auto` keeps the option
 * even when it is not the default, so the value stays selectable.
 */
function PolicyRow({
  tool,
  policy,
  onChange,
  origin,
}: {
  tool: ToolInfo;
  policy: ToolPolicy;
  onChange: (toolName: string, policy: ToolPolicy) => void;
  /** Where the tool comes from, when it is not one Saale ships. */
  origin?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 space-y-0">
        <span className="text-sm">{tool.label}</span>
        <span className="text-muted-foreground text-xs"> - {tool.description}</span>
        {origin && <p className="text-muted-foreground text-xs">from {origin}</p>}
      </div>
      <Select
        value={policy}
        onValueChange={(value) => {
          if (value) onChange(tool.name, value as ToolPolicy);
        }}
      >
        <SelectTrigger className="w-24 shrink-0" aria-label={`Approval for ${tool.label}`}>
          <SelectValue>{() => TOOL_POLICY_LABELS[policy]}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          <SelectItem value="allow">Allow</SelectItem>
          {(tool.defaultPolicy === "auto" || policy === "auto") && (
            <SelectItem value="auto">Auto</SelectItem>
          )}
          <SelectItem value="ask">Ask</SelectItem>
          <SelectItem value="off">Block</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
