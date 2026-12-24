"use client";

import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "./collapsible-section";
import { PortsView } from "./ports-view";
import { usePorts } from "./use-ports";
import type { CoderSessionState } from "./use-coder-data";

/**
 * The Run view: what is listening, and the scripts worth starting.
 *
 * Opened from the footer menu, not shown beside the changes: a dev server
 * and a diff compete for the same eye, and the diff is the one that matters
 * while the agent works.
 */
export function RunView({
  sessionId,
  state,
  onRunScript,
}: {
  sessionId: string;
  state: CoderSessionState;
  onRunScript?: (name: string) => void;
}) {
  const ports = usePorts(sessionId, true);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PortsView view={ports} />
      {state.scripts.length > 0 && (
        <CollapsibleSection
          label="Scripts"
          defaultOpen={false}
          right={
            <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
              {state.scripts.length}
            </span>
          }
        >
          <div className="flex flex-col gap-1 px-3 py-1.5">
            {state.scripts.map((script) => (
              <div key={script.name} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-xs">{script.name}</span>
                <span className="text-muted-foreground min-w-0 truncate font-mono text-[10px]">
                  {script.runCommand}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0 gap-1"
                  onClick={() => onRunScript?.(script.runCommand)}
                >
                  <Play className="h-3 w-3" />
                  Run
                </Button>
              </div>
            ))}
          </div>
        </CollapsibleSection>
      )}
    </div>
  );
}
