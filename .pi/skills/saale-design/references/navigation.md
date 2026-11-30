# Navigation

## Dashboard Navigation

The dashboard uses a **floating console bar** across the top of the shell — flat,
bordered, rounded like every other panel, with an orange-tick active state.

### Structure (from `src/components/layout/top-bar.tsx`)

```
nav[data-slot=top-bar] (hidden md:flex h-12 rounded-2xl border bg-card px-2)
├─ Brand: ChevronRight (orange) + workspace name (+ an "Admin" badge in that area) → /dashboard/chat,
│  with the build under it as a console label that opens the changelog
├─ Separator (vertical)
├─ Items: the user's visible items, in the user's order (+ Admin for admins)
│  ├─ Link: icon + label
│  └─ Menu (DropdownMenu): the area's pages, grouped, with the current one marked
└─ Actions: search (⌘K), notification bell, theme toggle, then the area's last item
```

- The bar is the first row of `.shell-frame`; the page keeps the rest. The shell
  never scrolls, the bar never moves.
- **Labels from `xl`.** Below that an item is its icon; `aria-label` and `title`
  carry the name. Space is what the bar is short of, not meaning.
- **An area with pages of its own is a menu**, not a second navigation column.
  The trigger names the area; the menu opens its pages. Settings groups them
  through `src/lib/navigation/settings-nav.ts`, Mail lists the user's accounts
  under "All mail", Jobs and the admin items list theirs from their registries.
  Never build a second column for them.
- **The build number lives under the wordmark**, as the brand's second line, and
  opens the changelog. It is a console label, so it sits where the identity is
  rather than taking room from the items.
- **Space is budgeted**: the items row is the only part that may scroll, and
  `e2e/sidebar-nav.spec.ts` fails when all ten items no longer fit at 1280px.

### Nav Items Come From the Registry

`src/lib/navigation/sidebar-nav.ts` is the single source of truth for ids, routes,
labels, and the default order. The desktop bar, the mobile bottom bar, and the
settings editor all resolve items through it:

- `SIDEBAR_NAV_ITEMS` — registry in default order (id, href, label, `mobileLabel`).
- `useSidebarNav()` (`src/components/providers/sidebar-nav-provider.tsx`) — the
  user's layout: `entries` (every item, in order, with `hidden`) and `visibleItems`.
- The bar shows a registry item's `mobileLabel` where it has one: the bar has
  less room than the column had, so Infrastructure reads "Servers" there.
- Icons live in the client-only `src/components/layout/sidebar-nav-icons.ts`,
  typed `Record<SidebarNavItemId, LucideIcon>` so a new id must get an icon.
- The stored layout is `AppSettings.sidebarItems` — an ordered `[{ id, hidden }]`
  array served by `/api/settings/sidebar-nav`. It is always **resolved against the
  registry** (unknown ids dropped, ids added later appended visible, an all-hidden
  layout falls back to the default), so nav items can change without a migration.
- **Never hardcode a nav list in a component.** Add the item to the registry, give
  it an icon, and it shows up in the bar, the bottom bar, and the settings
  editor automatically.
- Users reorder (drag, or ↑/↓ on touch) and hide items in **Settings → Appearance
  → Navigation** (`src/app/dashboard/settings/components/sidebar-nav-editor.tsx`); at
  least one non-pinned item must stay visible. Pinned ids
  (`PINNED_SIDEBAR_NAV_IDS` — today just `settings`) can never be hidden: the
  toggle is disabled in the editor and `normalizeSidebarNav` force-reveals them,
  so hiding Settings can't lock a user out of the editor.
- Mail is the one item with extra behaviour: once the user has accounts it
  becomes a menu, with "All mail" and one row per account.

### Nav Item States

```tsx
/* Console bar item — active gets an accent fill; the mark is the row's own */
function topBarItemClass(active: boolean, extra = "") {
  return cn(
    "relative flex h-8 shrink-0 items-center gap-1 rounded-lg px-1.5 text-[12.5px] whitespace-nowrap transition-colors duration-150",
    active
      ? "bg-accent text-foreground font-medium after:absolute after:inset-x-1.5 after:bottom-1 after:h-0.5 after:rounded-full after:bg-primary"
      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground font-normal",
    extra,
  );
}
```

- **Active:** `bg-accent` fill + `font-medium`
- **Inactive:** `text-muted-foreground`, hover `bg-accent/60`, `font-normal`
- **Never** `bg-white/N` for either state
- **The orange mark is one element for the whole row** (`data-slot="nav-mark"`),
  measured from the active item and slid there with a `transform`/`width`
  transition. It costs one line instead of a pseudo-element per item, and it is
  what makes switching areas read as a movement. `prefers-reduced-motion` makes
  it jump, and the item keeps a static `after:` line until the first
  measurement so nothing flickers on load.

### Console Version Line

The build under the wordmark is the canonical console micro-label:

```tsx
<div className="flex min-w-0 flex-col items-start">
  <Link href="/dashboard/chat" className="max-w-40 truncate text-[15px] leading-tight font-bold">
    {workspaceName}
  </Link>
  <Button
    variant="ghost"
    className="console-label hover:text-foreground h-4 gap-1 px-0 leading-none"
    title="Changelog"
  >
    {APP_VERSION}
  </Button>
</div>
```

Reproduce this pattern for other "console identity" moments: `console-label` + short orange tick line.

### Bar Rules

- **Height:** `h-12`, rounded like a panel, one gutter away from the page
- **Icons:** `h-4 w-4`, `gap-1` to the label
- **Items:** sentence case, `text-[12.5px]`
- **Search:** a ghost icon button; it opens the ⌘K dialog
  (`src/components/layout/command-palette.tsx`), which takes every result kind
  behind one row of filter chips. It is a Dialog on purpose: the box needs the
  whole width for one input, and no sheet has that shape. `CommandPalette` is
  rendered once by `CommandPaletteProvider` in the app shell, so the bar's
  search button, the phone bar's button and the shortcut all open the same box.
- **Admin item:** only rendered for admin users, same styling, after the user's
  items — it is not part of the user's layout and can't be reordered or hidden
  (the bottom bar appends it the same way)
- **Admin area:** the same bar renders `ADMIN_NAV_ITEMS`, the "Admin" badge on
  the wordmark, and a Back to app item at the end

## Mobile Navigation

On < 768px the bar is replaced by a **flat fixed bottom bar** (`src/components/layout/mobile-nav.tsx`) — not a sheet. It steps aside (`barStepsAside()`) on any view whose own composer owns the bottom edge, so send, attach and the microphone never sit one tap from an area:

```tsx
<nav className="border-border bg-card fixed inset-x-0 bottom-0 z-40 border-t md:hidden">
  <div className="flex h-14 items-center px-1">
    {navItems.map((item) => (
      <Link className="flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-lg px-0.5 py-1.5">
        <Icon
          className={cn("h-5 w-5", isActive ? "text-primary stroke-[2.5px]" : "stroke-[1.5px]")}
        />
        <span className="max-w-full truncate text-[10px] font-medium">{item.label}</span>
      </Link>
    ))}
  </div>
</nav>
```

- **Flat `bg-card` + `border-t`** — no blur, no frosted glass
- **6 equal-width items** (`flex-1 min-w-0`) that fit 320px screens (8 still fit —
  verified at 320px in `e2e/mobile-content-fit.spec.ts`)
- **Route-aware:** on app pages it shows the user's visible layout, with an extra
  **Admin** item appended for admins (`useIsAdmin` from `@/hooks/use-is-admin`);
  inside `/admin/*` it mirrors `ADMIN_NAV_ITEMS` (from `@/components/admin/admin-nav`)
  plus a **Dashboard** item as the way back to the app
- **Active:** orange icon (`text-primary` + heavier stroke)
- **Labels:** 10px (9px below 360px), truncated as a safety net
- Pages must leave bottom padding for the bar (`pb-14 md:pb-0` pattern / the app shell handles it)

## Breadcrumbs

For nested views within a section:

```tsx
<Breadcrumb>
  <BreadcrumbList>
    <BreadcrumbItem>
      <BreadcrumbLink href="/dashboard/mail">Mail</BreadcrumbLink>
    </BreadcrumbItem>
    <BreadcrumbSeparator />
    <BreadcrumbItem>
      <BreadcrumbPage>Inbox</BreadcrumbPage>
    </BreadcrumbItem>
  </BreadcrumbList>
</Breadcrumb>
```

- Place above the page heading, inside the content area
- Sentence case: "Inbox" not "INBOX"

## Rules

- **The nav is a floating bar** one gutter from the window edge — the only exception is the phone's bottom bar.
- **Active state = accent fill + orange line.** Never a `bg-white/N` tint.
- **An icon never stands alone without a name.** `aria-label` and `title` carry it below `xl`.
- **An area with pages opens a menu.** Never a second navigation column.
- **Mobile uses the bottom bar.** Not a sheet, not a hamburger.
- **A composer owns the bottom edge.** Inside an open chat the bar is not rendered at all, and the chat's own sheet carries the areas (`mobile-areas.tsx`), so nothing is one mistap from send.

## Common Mistakes

| Mistake                                 | Fix                                               |
| --------------------------------------- | ------------------------------------------------- |
| Frosted-glass mobile nav                | Flat `bg-card border-t` bottom bar                |
| Active item without orange bar          | `before:` pseudo-element tick (3px, `bg-primary`) |
| `bg-white/N` nav fills                  | `bg-accent` / `hover:bg-accent/60`                |
| Icon without a name below `xl`          | `aria-label` + `title` on the item                |
| A second nav column for an area's pages | A DropdownMenu on the area's item                 |
| Version text in body font               | `console-label` + normal-case version             |
