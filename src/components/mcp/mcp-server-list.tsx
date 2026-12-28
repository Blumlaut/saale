"use client";

import type { ReactNode } from "react";
import { Separator } from "@/components/ui/separator";
import type { McpServer } from "@/hooks/use-mcp-servers";
import { McpServerRow } from "./mcp-server-row";

/** Servers one per row, with a divider between them. */
export function McpServerList({
  servers,
  actions,
}: {
  servers: McpServer[];
  actions?: (server: McpServer) => ReactNode;
}) {
  return (
    <div>
      {servers.map((server, index) => (
        <div key={server.id}>
          {index > 0 && <Separator />}
          <McpServerRow server={server} actions={actions?.(server)} />
        </div>
      ))}
    </div>
  );
}
