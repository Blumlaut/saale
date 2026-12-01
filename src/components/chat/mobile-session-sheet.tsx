"use client";

import { PanelLeft } from "lucide-react";
import { MobileNavSheet } from "@/components/layout/mobile-nav-sheet";

/**
 * The chat header's way into the drawer. The trigger is a bare span so it can
 * sit inside header rows without nesting interactive elements.
 */
export function MobileSessionSheet({
  activeSessionId,
  onNewChat,
}: {
  activeSessionId?: string;
  onNewChat?: () => void;
}) {
  return (
    <MobileNavSheet
      trigger={
        <span className="hover:bg-accent/60 inline-flex h-8 w-8 items-center justify-center rounded transition-colors">
          <PanelLeft className="h-4 w-4" />
        </span>
      }
      {...(activeSessionId ? { activeSessionId } : {})}
      {...(onNewChat ? { onNewChat } : {})}
    />
  );
}
