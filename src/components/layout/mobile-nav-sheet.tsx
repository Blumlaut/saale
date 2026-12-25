"use client";

import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { isSidebarNavActive } from "@/lib/navigation/sidebar-nav";
import { MobileAreaGrid } from "@/components/layout/mobile-areas";
import { SessionSidebar } from "@/components/chat/session-sidebar";

/**
 * The phone's navigation. The top bar and the chat header open this one drawer:
 * areas first, then the conversations that live under the current one.
 *
 * There is no bottom bar. A chat's composer owns that edge, so send, attach and
 * the microphone never sit one tap from an area.
 */
export function MobileNavSheet({
  brand,
  trigger,
  triggerLabel = "Open navigation",
  activeSessionId,
  onNewChat,
  rail,
}: {
  /** The wordmark, so the drawer carries the build the desktop bar shows. */
  brand?: React.ReactNode;
  /** What opens it: the bar's menu button, or a chat header's panel icon. */
  trigger: React.ReactNode;
  /** The trigger's name, for a drawer that opens something other than the nav. */
  triggerLabel?: string;
  activeSessionId?: string;
  onNewChat?: () => void;
  /** Replaces the conversation list, for a rail that carries more than chats. */
  rail?: React.ReactNode;
}) {
  const inAdminPanel = usePathname().startsWith("/admin");

  return (
    <Sheet>
      <SheetTrigger aria-label={triggerLabel}>{trigger}</SheetTrigger>
      <SheetContent side="left" className="w-[300px] max-w-[85vw] gap-0 p-0">
        {/* The brand row is the room the close button sits in. */}
        {brand ? (
          <div
            data-slot="drawer-brand"
            className="border-border flex h-12 shrink-0 items-center border-b"
          >
            {brand}
          </div>
        ) : (
          <div className="h-11 shrink-0" />
        )}
        <MobileAreaGrid />
        {/* Chats mean nothing inside the admin panel, so it gets the sections alone. */}
        {inAdminPanel ? null : (
          <div className="border-border flex min-h-0 flex-1 flex-col border-t">
            {rail ?? (
              <SessionSidebar
                {...(activeSessionId ? { activeSessionId } : {})}
                {...(onNewChat ? { onNewChat } : {})}
              />
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** The bar's menu button, named after the area in front of the user. */
export function MobileNavTrigger() {
  const pathname = usePathname();
  const { visibleItems } = useSidebarNav();
  const area = visibleItems.find((item) => isSidebarNavActive(item.href, pathname));
  const label = pathname.startsWith("/admin")
    ? "Admin"
    : (area?.mobileLabel ?? area?.label ?? "Saale");

  return (
    <span className="hover:bg-accent/60 -ml-1 inline-flex h-9 items-center gap-2 rounded-lg px-2 transition-colors md:hidden">
      <Menu className="h-4.5 w-4.5" />
      <span className="text-[13.5px] font-semibold">{label}</span>
    </span>
  );
}
