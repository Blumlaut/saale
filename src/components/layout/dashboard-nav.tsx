"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { fetchJson } from "@/lib/http";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { SIDEBAR_NAV_ICONS } from "@/components/layout/sidebar-nav-icons";
import { isSidebarNavActive, type SidebarNavItem } from "@/lib/navigation/sidebar-nav";
import {
  SETTINGS_GROUPS,
  SETTINGS_GROUP_LABELS,
  SETTINGS_SECTIONS,
  settingsSectionsInGroup,
} from "@/lib/navigation/settings-nav";
import type { EmailAccount } from "@/types/shared";
import {
  TopBar,
  TopBarActions,
  TopBarBrand,
  TopBarNav,
  topBarItemClass,
  type TopBarEntry,
  type TopBarMenuGroup,
} from "@/components/layout/top-bar";
import Link from "next/link";
import { Shield } from "lucide-react";

/** The pages of an item, as the menu shows them. */
function sectionGroups(
  item: SidebarNavItem,
  pathname: string,
  currentId: string | undefined,
): TopBarMenuGroup[] {
  if (item.id === "settings") {
    return SETTINGS_GROUPS.map((group) => ({
      label: SETTINGS_GROUP_LABELS[group] ?? null,
      items: settingsSectionsInGroup(group).map((section) => ({
        id: section.id,
        href: section.href,
        label: section.label,
        current: currentId === section.id,
      })),
    })).filter((group) => group.items.length > 0);
  }

  return [
    {
      label: null,
      items: (item.sections ?? []).map((section) => ({
        id: section.id,
        href: section.href,
        label: section.label,
        current: currentId === section.id || pathname === section.href,
      })),
    },
  ];
}

/** The bar has less room than the column had, so it prefers a registry's short label. */
function barLabel(item: SidebarNavItem): string {
  return item.mobileLabel ?? item.label;
}

/** The section the page in front of the user belongs to. */
function currentSectionId(item: SidebarNavItem, pathname: string): string | undefined {
  const sections = item.id === "settings" ? SETTINGS_SECTIONS : (item.sections ?? []);
  return sections.find(
    (section) => pathname === section.href || pathname.startsWith(`${section.href}/`),
  )?.id;
}

export function DashboardNav({ workspaceName }: { workspaceName: string }) {
  const pathname = usePathname();
  const activeAccountId = useSearchParams().get("accountId");
  const { visibleItems } = useSidebarNav();
  const isAdmin = useIsAdmin();
  const [emailAccounts, setEmailAccounts] = useState<EmailAccount[]>([]);

  // The user's mail accounts, in the Mail menu.
  useEffect(() => {
    fetchJson<{ accounts: EmailAccount[] }>("/api/email/accounts")
      .then((data) => setEmailAccounts(data.accounts ?? []))
      .catch((err) => {
        console.error("Failed to read the mail accounts:", err);
      });
  }, []);

  /** Mail opens the inbox, and its accounts sit in the menu beside it. */
  const mailEntry = (item: SidebarNavItem): TopBarEntry => {
    if (emailAccounts.length === 0) {
      return {
        kind: "link",
        id: item.id,
        href: item.href,
        label: barLabel(item),
        icon: SIDEBAR_NAV_ICONS[item.id],
        active: isSidebarNavActive(item.href, pathname),
      };
    }

    return {
      kind: "menu",
      id: item.id,
      label: barLabel(item),
      icon: SIDEBAR_NAV_ICONS[item.id],
      active: isSidebarNavActive(item.href, pathname),
      groups: [
        {
          label: null,
          items: [
            {
              id: "all",
              href: item.href,
              label: "All mail",
              current: pathname === "/dashboard/mail" && !activeAccountId,
            },
            ...emailAccounts.map((account) => ({
              id: account.id,
              href: `/dashboard/mail?accountId=${account.id}`,
              label: account.email.split("@")[0] ?? account.email,
              hint: account.enabled ? undefined : "off",
              current: activeAccountId === account.id,
              leading: (
                <span className="bg-muted/50 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold">
                  {account.email[0]?.toUpperCase() ?? "?"}
                </span>
              ),
            })),
          ],
        },
      ],
    };
  };

  const entries: TopBarEntry[] = visibleItems.map((item) => {
    if (item.id === "mail") return mailEntry(item);

    if (item.id === "settings" || (item.sections?.length ?? 0) > 0) {
      return {
        kind: "menu",
        id: item.id,
        label: barLabel(item),
        icon: SIDEBAR_NAV_ICONS[item.id],
        active: isSidebarNavActive(item.href, pathname),
        groups: sectionGroups(item, pathname, currentSectionId(item, pathname)),
      };
    }

    return {
      kind: "link",
      id: item.id,
      href: item.href,
      label: barLabel(item),
      icon: SIDEBAR_NAV_ICONS[item.id],
      active: isSidebarNavActive(item.href, pathname),
    };
  });

  return (
    <TopBar brand={<TopBarBrand name={workspaceName} inDrawer />}>
      <TopBarBrand name={workspaceName} />
      <TopBarNav entries={entries} />
      <TopBarActions>
        {isAdmin ? (
          <Link
            href="/admin/models"
            title="Admin"
            aria-label="Admin"
            aria-current={pathname.startsWith("/admin") ? "page" : undefined}
            className={topBarItemClass(pathname.startsWith("/admin"))}
          >
            <Shield className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">Admin</span>
          </Link>
        ) : null}
      </TopBarActions>
    </TopBar>
  );
}
