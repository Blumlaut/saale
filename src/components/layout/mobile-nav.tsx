"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { Home, Search, Shield, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { SIDEBAR_NAV_ICONS } from "@/components/layout/sidebar-nav-icons";
import { ADMIN_NAV_ITEMS } from "@/components/admin/admin-nav";
import { useCommandPalette } from "@/components/providers/command-palette-provider";
import { useSessionPermissions } from "@/hooks/use-session-permissions";
import { hasGrant } from "@/lib/permissions/roles";
import { canOpenAdminItem } from "@/lib/navigation/admin-sections";
import { Button } from "@/components/ui/button";

interface MobileNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

function isItemActive(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Whether the view in front of the user has a composer at the bottom edge, where
 * the bar would sit one tap away from send, attach and the microphone. A chat
 * owns that edge on a phone; its own sheet still lists the areas.
 */
export function barStepsAside(pathname: string): boolean {
  const [, area, ...rest] = pathname.split("/").filter(Boolean);
  // /dashboard/chat/<sessionId>
  if (area === "chat") return rest.length >= 1;
  // /dashboard/coder/<projectId>/<chatId>
  if (area === "coder") return rest.length >= 2;
  return false;
}

/**
 * The mobile bottom bar. On app pages it mirrors the user's navigation layout
 * (admins get the Admin item appended); inside the admin panel it mirrors the
 * admin bar and swaps in a Dashboard item as the way back to the app.
 *
 * Icons only, with the active one in the accent colour under a tick: labels
 * cost the height this bar exists to save, and eight of them truncate on a
 * 320px phone.
 */
export function MobileNav() {
  const pathname = usePathname();
  const { show: showPalette } = useCommandPalette();
  const { visibleItems } = useSidebarNav();
  const access = useSessionPermissions();
  const isAdmin = access ? hasGrant(access.permissions, "admin", "access") : false;
  const inAdminPanel = pathname.startsWith("/admin");

  const adminItems = access
    ? ADMIN_NAV_ITEMS.filter((item) => canOpenAdminItem(item.href, item.action, access.permissions))
    : [];

  const items: MobileNavItem[] = inAdminPanel
    ? [
        ...adminItems.map(({ href, label, icon }) => ({ href, label, icon })),
        { href: "/dashboard/chat", label: "Dashboard", icon: Home },
      ]
    : [
        ...visibleItems.map((item) => ({
          href: item.href,
          label: item.mobileLabel ?? item.label,
          icon: SIDEBAR_NAV_ICONS[item.id],
        })),
        ...(isAdmin ? [{ href: "/admin/models", label: "Admin", icon: Shield }] : []),
      ];

  if (barStepsAside(pathname)) return null;

  return (
    <nav className="mobile-nav border-border bg-card fixed inset-x-0 bottom-0 z-40 border-t md:hidden">
      <div className="flex h-11 items-center px-1.5">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Search"
          className="h-full flex-none rounded-none px-2"
          onClick={showPalette}
        >
          <Search className="h-5 w-5 stroke-[1.5px]" />
        </Button>
        {items.map((item) => {
          const isActive = isItemActive(item.href, pathname);
          const Icon = item.icon;

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "relative flex h-full min-w-0 flex-1 items-center justify-center transition-colors",
                isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isActive && (
                <span
                  aria-hidden
                  className="bg-primary absolute top-0 left-1/2 h-0.5 w-4.5 -translate-x-1/2"
                />
              )}
              <Icon className={cn("h-5 w-5", isActive ? "stroke-[2.5px]" : "stroke-[1.5px]")} />
            </Link>
          );
        })}
      </div>
      {/* Safe area padding for devices with home indicator */}
      <div className="h-safe-area-inset-bottom" />
    </nav>
  );
}
