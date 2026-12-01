"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { Home, Shield, type LucideIcon } from "lucide-react";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { useSessionPermissions } from "@/hooks/use-session-permissions";
import { SIDEBAR_NAV_ICONS } from "@/components/layout/sidebar-nav-icons";
import { ADMIN_NAV_ITEMS } from "@/components/admin/admin-nav";
import { hasGrant } from "@/lib/permissions/roles";
import { canOpenAdminItem } from "@/lib/navigation/admin-sections";
import { isSidebarNavActive } from "@/lib/navigation/sidebar-nav";

interface AreaItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

function isItemActive(href: string, pathname: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Every place the phone can go, in the user's own order. Inside the admin panel
 * it lists the admin sections, with the dashboard as the way back to the app.
 *
 * The phone has no bar of its own: a chat's composer owns the bottom edge, so
 * navigation lives in a drawer that the top bar and the chat header both open.
 */
export function MobileAreaGrid() {
  const pathname = usePathname();
  const { visibleItems } = useSidebarNav();
  const access = useSessionPermissions();
  const isAdmin = access ? hasGrant(access.permissions, "admin", "access") : false;
  const inAdminPanel = pathname.startsWith("/admin");

  const items: AreaItem[] = inAdminPanel
    ? [
        ...(access
          ? ADMIN_NAV_ITEMS.filter((item) =>
              canOpenAdminItem(item.href, item.action, access.permissions),
            ).map(({ href, label, icon }) => ({ href, label, icon }))
          : []),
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

  return (
    <nav
      aria-label="Areas"
      className="grid shrink-0 grid-cols-2 gap-0.5 p-1.5"
      data-slot="mobile-areas"
    >
      {items.map((item) => {
        const active = inAdminPanel
          ? isItemActive(item.href, pathname)
          : isSidebarNavActive(item.href, pathname);
        const Icon = item.icon;

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-9 items-center gap-2 rounded-lg px-2 text-[12.5px] transition-colors",
              active
                ? "bg-accent text-foreground font-medium"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <Icon
              className={cn("h-4 w-4 shrink-0", active ? "text-primary" : "text-muted-foreground")}
            />
            <span className="truncate">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
