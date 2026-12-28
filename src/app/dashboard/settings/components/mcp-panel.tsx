"use client";

import { useState } from "react";
import { GlassPanel, GlassPanelContent } from "@/components/ui/glass-panel";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { FileJson, Loader2, Plug, Plus } from "lucide-react";
import { useMcpServers } from "@/hooks/use-mcp-servers";
import { isCategoryEnabled } from "@/lib/pi/tool-categories";
import { McpServerList } from "@/components/mcp/mcp-server-list";
import {
  McpServerManagerDialogs,
  McpServerManagerRowActions,
  useMcpServerManager,
} from "@/components/mcp/mcp-server-manager";
import { McpImportDialog } from "@/components/mcp/mcp-import-dialog";
import type { ToolPolicy } from "@/lib/pi/tool-infos";
import { withToolPolicy } from "@/components/mcp/mcp-policy";
import { useUserSettings } from "./user-settings-provider";

/**
 * Settings → MCP. A server configured here connects to every agent session the
 * user starts, so it "just works" in chat, Telegram and jobs. The MCP tool
 * category in Settings → Tools decides whether any of them connect.
 */
export function McpPanel() {
  const { settings, update } = useUserSettings();
  // The MCP category switch decides whether any of these servers connect.
  const paused = settings ? !isCategoryEnabled(settings.defaultToolConfig, "mcp") : false;
  const {
    servers,
    loading,
    updateServer,
    deleteServer,
    createServer,
    importServers,
    testServer,
    startOAuth,
    readOAuthStatus,
    completeOAuth,
    signOutOAuth,
    loadTools,
    loadServers,
  } = useMcpServers();

  const [importOpen, setImportOpen] = useState(false);

  // A project's servers are configured in the project's settings, so this panel
  // lists only the account's own.
  const ownServers = servers.filter((server) => !server.projectId);

  const manager = useMcpServerManager(
    { create: createServer, update: updateServer, remove: deleteServer },
    { onDialogClose: () => void loadServers() },
  );

  /** A tool's own policy outlives the server's, so it is the account's setting. */
  const handleToolPolicyChange = (toolName: string, policy: ToolPolicy | null) => {
    if (!settings) return;
    update({ toolPolicies: withToolPolicy(settings.toolPolicies, toolName, policy) });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <>
      <GlassPanel>
        <GlassPanelContent className="p-0">
          <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-5 pb-4 md:px-6">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-lg font-medium">
                <Plug className="h-5 w-5" />
                MCP servers
              </h3>
              <p className="text-muted-foreground mt-1 text-sm">
                Connect Model Context Protocol servers. Each one connects in the chats you switch it
                on for, and its tools are available there.
              </p>
              {paused && (
                <p className="text-muted-foreground mt-1 text-sm">
                  Paused: the MCP category is off in Tools, so no server connects.
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="secondary"
                aria-label="Import config"
                onClick={() => setImportOpen(true)}
              >
                <FileJson className="h-4 w-4 md:mr-2" />
                <span className="hidden md:inline">Import</span>
              </Button>
              <Button size="sm" aria-label="Add server" onClick={manager.openAdd}>
                <Plus className="h-4 w-4 md:mr-2" />
                <span className="hidden md:inline">Add server</span>
              </Button>
            </div>
          </div>

          <Separator />

          {ownServers.length === 0 ? (
            <div className="flex flex-col items-center px-4 py-10 text-center md:px-6">
              <Plug className="text-muted-foreground/50 h-8 w-8" />
              <p className="text-muted-foreground mt-3 text-sm">
                No MCP servers yet. Add one to extend the assistant with tools from another service.
              </p>
            </div>
          ) : (
            <McpServerList
              servers={ownServers}
              actions={(server) => <McpServerManagerRowActions server={server} manager={manager} />}
            />
          )}
        </GlassPanelContent>
      </GlassPanel>

      <McpServerManagerDialogs
        manager={manager}
        onTest={testServer}
        onStartOAuth={startOAuth}
        onOAuthStatus={readOAuthStatus}
        onSignOutOAuth={signOutOAuth}
        onCompleteOAuth={completeOAuth}
        loadTools={loadTools}
        toolPolicies={(settings?.toolPolicies ?? {}) as Record<string, ToolPolicy>}
        onToolPolicyChange={handleToolPolicyChange}
        deleteDescription="The assistant loses this server's tools in every chat. Any OAuth sign-in or stored token for it is deleted."
      />

      <McpImportDialog open={importOpen} onOpenChange={setImportOpen} onImport={importServers} />
    </>
  );
}
