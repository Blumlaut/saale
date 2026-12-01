"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useSessionPermissions } from "@/hooks/use-session-permissions";
import type { AdminAction } from "@/lib/permissions/statements";
import { ArrowLeft, Bot, Users, Settings, KeyRound, Puzzle, type LucideIcon } from "lucide-react";
import {
  canOpenAdminItem,
  isAdminItemPath,
  matchAdminSection,
  visibleAdminSections,
} from "@/lib/navigation/admin-sections";
import {
  TopBar,
  TopBarActions,
  TopBarBrand,
  TopBarNav,
  topBarItemClass,
  type TopBarEntry,
} from "@/components/layout/top-bar";

export interface AdminNavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** The admin slice the page needs; a role without it never sees the item. */
  action: AdminAction;
}

/** The admin panel's items. shared by the top bar and the mobile bottom bar. */
export const ADMIN_NAV_ITEMS: readonly AdminNavItem[] = [
  { href: "/admin/models", label: "Models", icon: Bot, action: "models" },
  { href: "/admin/users", label: "Users", icon: Users, action: "users" },
  { href: "/admin/roles", label: "Roles", icon: KeyRound, action: "roles" },
  { href: "/admin/plugins", label: "Plugins", icon: Puzzle, action: "plugins" },
  { href: "/admin/settings", label: "Settings", icon: Settings, action: "settings" },
];

/**
 * The admin bar. Same frame, items and actions as the dashboard's: only the
 * items, the badge and the way back differ.
 */
export function AdminNav({ workspaceName }: { workspaceName: string }) {
  const pathname = usePathname();
  const access = useSessionPermissions();
  const items = access
    ? ADMIN_NAV_ITEMS.filter((item) => canOpenAdminItem(item.href, item.action, access.permissions))
    : [];

  const entries: TopBarEntry[] = items.map((item) => {
    const sections = access ? visibleAdminSections(item.href, access.permissions) : [];
    const active = isAdminItemPath(item.href, pathname);

    if (sections.length === 0) {
      return {
        kind: "link",
        id: item.href,
        href: item.href,
        label: item.label,
        icon: item.icon,
        active,
      };
    }

    const currentId = matchAdminSection(sections, pathname)?.id;
    return {
      kind: "menu",
      id: item.href,
      label: item.label,
      icon: item.icon,
      active,
      groups: [
        {
          label: null,
          items: sections.map((section) => ({
            id: section.id,
            href: section.href,
            label: section.label,
            current: currentId === section.id,
          })),
        },
      ],
    };
  });

  return (
    <TopBar brand={<TopBarBrand name={workspaceName} badge="Admin" inDrawer />}>
      <TopBarBrand name={workspaceName} badge="Admin" />
      <TopBarNav entries={entries} />
      <TopBarActions>
        <Link
          href="/dashboard/chat"
          title="Back to app"
          aria-label="Back to app"
          className={topBarItemClass(false)}
        >
          <ArrowLeft className="h-4 w-4 shrink-0" />
          <span className="hidden xl:inline">Back to app</span>
        </Link>
      </TopBarActions>
    </TopBar>
  );
}
