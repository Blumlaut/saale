"use client";

import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { PanelLeft } from "lucide-react";
import { MobileAreas } from "@/components/layout/mobile-areas";
import { SessionSidebar } from "./session-sidebar";

/**
 * Mobile session list. icon trigger + sheet. The trigger is a bare span
 * (SheetTrigger renders the button) so it can sit inside header rows without
 * nesting interactive elements.
 *
 * The sheet carries the areas as well: inside a chat the bottom bar is gone, so
 * this is where the rest of the app is one tap away.
 */
export function MobileSessionSheet({
  activeSessionId,
  onNewChat,
}: {
  activeSessionId?: string;
  onNewChat?: () => void;
}) {
  return (
    <Sheet>
      <SheetTrigger aria-label="Open session list">
        <span className="hover:bg-accent/60 inline-flex h-8 w-8 items-center justify-center rounded transition-colors">
          <PanelLeft className="h-4 w-4" />
        </span>
      </SheetTrigger>
      <SheetContent side="left" className="w-4/5 max-w-[300px] gap-0 p-0 pt-11">
        <div className="min-h-0 flex-1">
          <SessionSidebar
            {...(activeSessionId ? { activeSessionId } : {})}
            {...(onNewChat ? { onNewChat } : {})}
          />
        </div>
        <MobileAreas />
      </SheetContent>
    </Sheet>
  );
}
