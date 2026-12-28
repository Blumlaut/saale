"use client";

import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

/** The button that syncs every account a settings section lists. */
export function SyncAllButton({
  busy,
  variant,
  onClick,
}: {
  busy: boolean;
  variant: "outline" | "secondary";
  onClick: () => void;
}) {
  return (
    <Button variant={variant} size="sm" onClick={onClick} disabled={busy}>
      {busy ? (
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <RefreshCw className="mr-2 h-4 w-4" />
      )}
      Sync All
    </Button>
  );
}

/** The switch a connected account's row carries to pause its sync. */
export function EnableSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground text-xs">Enable</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** The tail of an account's meta line: when it synced last, or that it never did. */
export function lastSyncedSuffix(lastSyncedAt: string | null | undefined): string {
  return lastSyncedAt
    ? ` · Last synced ${new Date(lastSyncedAt).toLocaleString()}`
    : " · Never synced";
}
