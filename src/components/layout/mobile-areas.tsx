"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { Shield } from "lucide-react";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { SIDEBAR_NAV_ICONS } from "@/components/layout/sidebar-nav-icons";
import { isSidebarNavActive } from "@/lib/navigation/sidebar-nav";

/**
 * The areas, for the views where the bottom bar steps aside. A chat owns the
 * bottom edge on a phone, so its own sheet lists where else you can go.
 */
export function MobileAreas() {
  const pathname = usePathname();
  const { visibleItems } = useSidebarNav();
  const isAdmin = useIsAdmin();

  return (
    <nav
      aria-label="Areas"
      className="border-border shrink-0 border-t p-1.5"
      data-slot="mobile-areas"
    >
      {visibleItems.map((item) => {
        const Icon = SIDEBAR_NAV_ICONS[item.id];
        const active = isSidebarNavActive(item.href, pathname);

        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors",
              active
                ? "bg-accent text-foreground before:bg-primary font-medium before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate">{item.mobileLabel ?? item.label}</span>
          </Link>
        );
      })}

      {isAdmin ? (
        <Link
          href="/admin/models"
          className="text-muted-foreground hover:bg-accent/60 hover:text-foreground flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors"
        >
          <Shield className="h-4 w-4 shrink-0" />
          <span className="truncate">Admin</span>
        </Link>
      ) : null}
    </nav>
  );
}
