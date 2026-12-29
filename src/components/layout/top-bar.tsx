"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { useTheme } from "next-themes";
import { useColorMode } from "@/hooks/use-color-mode";
import { useAppUpdate } from "@/hooks/use-app-update";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useCommandPalette } from "@/components/providers/command-palette-provider";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { LaserStrobeButton } from "@/components/layout/laser-strobe";
import { ChangelogSheet } from "@/components/layout/changelog-sheet";
import { MobileNavSheet, MobileNavTrigger } from "@/components/layout/mobile-nav-sheet";
import { hasOwnHeader } from "@/lib/navigation/full-bleed-views";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APP_VERSION } from "@/lib/version";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Moon,
  Search,
  Sun,
  type LucideIcon,
} from "lucide-react";

/**
 * The one navigation bar. The dashboard and the admin panel render their items
 * through these parts, so the frame, the item states and the actions cannot
 * drift apart.
 *
 * Labels appear from `xl`; below it an item is its icon, with the label as the
 * accessible name and the tooltip. An area that has pages of its own is a menu:
 * its sections open under the item instead of a second navigation column, and a
 * chevron says so.
 */

/** A nav row. Active gets the accent fill and the orange line under it. */
export function topBarItemClass(active: boolean, extra = "") {
  return cn(
    "relative flex h-8 shrink-0 items-center gap-1 rounded-lg px-1.5 text-[12.5px] whitespace-nowrap transition-colors duration-150",
    active
      ? "bg-accent text-foreground font-medium after:absolute after:inset-x-1.5 after:bottom-1 after:h-0.5 after:rounded-full after:bg-primary"
      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground font-normal",
    extra,
  );
}

/** A page inside an area's menu. */
export interface TopBarMenuItem {
  id: string;
  href: string;
  label: string;
  /** A dim right-hand note: the rest of an email address, a count. */
  hint?: string | undefined;
  /** A marker before the label: an account's initial, a status dot. */
  leading?: React.ReactNode | undefined;
  /** The page in front of the user right now. */
  current?: boolean;
}

export interface TopBarMenuGroup {
  /** Console micro-label above the group; a null label renders none. */
  label: string | null;
  items: readonly TopBarMenuItem[];
}

export interface TopBarLink {
  kind: "link";
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
}

export interface TopBarMenu {
  kind: "menu";
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  groups: readonly TopBarMenuGroup[];
}

export type TopBarEntry = TopBarLink | TopBarMenu;

/**
 * The bar itself, pinned above the page content. On phones it keeps the actions
 * and opens navigation as a drawer: the rows are the desktop's, and a phone has
 * no bottom bar to reserve.
 */
export function TopBar({
  children,
  brand,
}: {
  children: React.ReactNode;
  /** What the drawer header shows on a phone. */
  brand?: React.ReactNode;
}) {
  const ownHeader = hasOwnHeader(usePathname());

  return (
    <nav
      data-slot="top-bar"
      aria-label="Main"
      className={cn(
        "top-bar border-border bg-card flex h-12 shrink-0 items-center gap-1 rounded-2xl border px-2",
        ownHeader && "hidden md:flex",
      )}
    >
      <MobileNavSheet {...(brand ? { brand } : {})} trigger={<MobileNavTrigger />} />
      {children}
    </nav>
  );
}

/**
 * Wordmark with the build under it, and the way back to the app. The version
 * opens the changelog, and carries a mark when a newer release exists.
 */
export function TopBarBrand({
  name,
  badge,
  inDrawer,
}: {
  name: string;
  badge?: string;
  /** The drawer's header: it shows at every width, the bar's copy only from `md`. */
  inDrawer?: boolean;
}) {
  const isAdmin = useIsAdmin();
  const update = useAppUpdate(isAdmin);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const newer = update?.updateAvailable ? update.latest : null;

  return (
    <div
      className={cn("shrink-0 items-center gap-2 pr-1 pl-2", inDrawer ? "flex" : "hidden md:flex")}
    >
      <ChevronRight className="text-primary h-4 w-4 shrink-0" />
      <div className="flex min-w-0 flex-col items-start">
        <div className="flex min-w-0 items-center gap-1.5">
          <Link
            href="/dashboard/chat"
            className="max-w-40 truncate text-[15px] leading-tight font-bold tracking-tight"
          >
            {name}
          </Link>
          {badge ? (
            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[10px] font-medium">
              {badge}
            </span>
          ) : null}
        </div>
        <Button
          variant="ghost"
          onClick={() => setChangelogOpen(true)}
          title={newer ? `Release ${newer.version} is available` : "Changelog"}
          aria-label={
            newer
              ? `${name} ${APP_VERSION}, release ${newer.version} available, changelog`
              : `${name} ${APP_VERSION}, changelog`
          }
          // the console label's tracking at a size that stays under the wordmark
          className="hover:text-foreground h-4 gap-1 px-0 text-[9.5px] leading-none font-semibold tracking-[0.14em]"
        >
          {APP_VERSION}
          {newer && <ArrowUp className="glow-primary text-primary size-3 shrink-0" aria-hidden />}
        </Button>
      </div>
      <ChangelogSheet open={changelogOpen} onOpenChange={setChangelogOpen} update={update} />
    </div>
  );
}

/** The items, in the user's order. */
export function TopBarNav({ entries }: { entries: readonly TopBarEntry[] }) {
  const row = useRef<HTMLDivElement | null>(null);
  const [mark, setMark] = useState<{ left: number; width: number } | null>(null);
  const activeId = entries.find((entry) => entry.active)?.id ?? null;
  // A reorder or a hide changes the row without changing the active item.
  const layout = entries.map((entry) => entry.id).join(",");

  // One mark for the whole bar, measured from the item it sits under: resizing,
  // a label appearing or a reorder all move it there.
  useEffect(() => {
    const element = row.current;
    if (!element) return;

    const measure = () => {
      const active = activeId
        ? element.querySelector<HTMLElement>(`[data-nav-id="${activeId}"]`)
        : null;
      const next = active ? { left: active.offsetLeft, width: active.offsetWidth } : null;
      setMark((current) =>
        current?.left === next?.left && current?.width === next?.width ? current : next,
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    for (const item of element.querySelectorAll("[data-nav-id]")) observer.observe(item);
    observer.observe(element);

    return () => observer.disconnect();
  }, [activeId, layout]);

  const markClass = mark ? "after:opacity-0" : undefined;

  return (
    <div
      ref={row}
      className="no-scrollbar relative hidden min-w-0 items-center gap-0.5 overflow-x-auto md:flex"
    >
      <Separator orientation="vertical" className="mx-1.5 h-5" />
      {mark ? (
        <span
          aria-hidden
          data-slot="nav-mark"
          // the active item's accent fill comes later in the tree, so the mark needs its own layer
          className="bg-primary pointer-events-none absolute bottom-1 z-10 h-0.5 rounded-full transition-[transform,width] duration-200 ease-out motion-reduce:transition-none"
          style={{
            transform: `translateX(${mark.left + 6}px)`,
            width: Math.max(0, mark.width - 12),
          }}
        />
      ) : null}
      {entries.map((entry) => {
        const face = (
          <>
            <entry.icon className="h-4 w-4 shrink-0" />
            <span className="hidden xl:inline">{entry.label}</span>
          </>
        );

        if (entry.kind === "link") {
          return (
            <Link
              key={entry.id}
              data-nav-id={entry.id}
              href={entry.href}
              title={entry.label}
              aria-label={entry.label}
              aria-current={entry.active ? "page" : undefined}
              className={topBarItemClass(entry.active, markClass)}
            >
              {face}
            </Link>
          );
        }

        return (
          <DropdownMenu key={entry.id}>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  data-nav-id={entry.id}
                  title={entry.label}
                  aria-label={entry.label}
                  aria-current={entry.active ? "page" : undefined}
                  className={topBarItemClass(entry.active, `group ${markClass ?? ""}`)}
                >
                  {face}
                  <ChevronDown
                    aria-hidden
                    data-slot="nav-menu-chevron"
                    className="size-2.5 shrink-0 opacity-70 transition-transform duration-150 group-data-[popup-open]:rotate-180 motion-reduce:transition-none xl:size-3"
                  />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-60">
              {entry.groups.map((group, index) => (
                <DropdownMenuGroup key={group.label ?? index}>
                  {group.label ? <DropdownMenuLabel>{group.label}</DropdownMenuLabel> : null}
                  {group.items.map((item) => (
                    <DropdownMenuItem
                      key={item.id}
                      render={
                        <Link href={item.href} aria-current={item.current ? "page" : undefined} />
                      }
                      className={cn("gap-2", item.current && "bg-accent/60 font-medium")}
                    >
                      {item.leading}
                      <span className="truncate">{item.label}</span>
                      {item.hint ? (
                        <span className="text-muted-foreground/60 ml-auto shrink-0 text-[10px]">
                          {item.hint}
                        </span>
                      ) : null}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </div>
  );
}

/**
 * Search, notifications, light and dark, and whatever the area ends with (the
 * admin panel's way back, the dashboard's Admin item).
 */
export function TopBarActions({ children }: { children?: React.ReactNode }) {
  const { show } = useCommandPalette();
  const { setTheme } = useTheme();
  const mode = useColorMode();

  return (
    <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">
      <Button
        variant="ghost"
        onClick={show}
        aria-label="Search"
        title="Search"
        className="text-muted-foreground h-8 shrink-0 gap-1.5 px-2 text-xs font-normal"
      >
        <Search className="h-3.5 w-3.5" />
      </Button>
      <NotificationBell />
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => setTheme(mode === "dark" ? "light" : "dark")}
        aria-label="Toggle theme"
        title="Toggle theme"
        className="hidden md:inline-flex"
      >
        <Sun className="h-3.5 w-3.5 dark:hidden" />
        <Moon className="hidden h-3.5 w-3.5 dark:block" />
      </Button>
      <LaserStrobeButton />
      {children}
    </div>
  );
}
