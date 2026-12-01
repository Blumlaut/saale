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
│  └─ Menu (DropdownMenu): icon + label + a chevron, the area's pages grouped,
│     with the current one marked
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
- **A menu says so with a chevron** (`data-slot="nav-menu-chevron"`) after the
  label. It is the only thing telling the two kinds apart before a click, so it
  turns over while the menu is open and a plain link never gets one.
- **The build number lives under the wordmark**, as the brand's second line, and
  opens the changelog. It is a console label, so it sits where the identity is
  rather than taking room from the items.
- **Space is budgeted**: the items row is the only part that may scroll, and
  `e2e/sidebar-nav.spec.ts` fails when all ten items no longer fit at 1280px.

### Nav Items Come From the Registry

`src/lib/navigation/sidebar-nav.ts` is the single source of truth for ids, routes,
labels, and the default order. The bar, the phone's drawer, and the settings
editor all resolve items through it:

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
  it an icon, and it shows up in the bar, the phone's drawer and the settings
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
  search button, the phone's bar button and the shortcut all open the same box.
- **Admin item:** only rendered for admin users, same styling, after the user's
  items — it is not part of the user's layout and can't be reordered or hidden
  (the phone's drawer appends it the same way)
- **Admin area:** the same bar renders `ADMIN_NAV_ITEMS`, the "Admin" badge on
  the wordmark, and a Back to app item at the end

## Mobile Navigation

On < 768px there is **no second navigation**: the bar stays, showing only the
drawer trigger (the current area's name next to a menu icon) and the actions
that fit — search and the bell. Every area lives in a left drawer
(`src/components/layout/mobile-nav-sheet.tsx`) that the bar opens.

```tsx
<Sheet>
  <SheetTrigger aria-label="Open navigation">
    <span className="hover:bg-accent/60 -ml-1 inline-flex h-9 items-center gap-2 rounded-lg px-2">
      <Menu className="h-4.5 w-4.5" />
      <span className="text-[13.5px] font-semibold">{area}</span>
    </span>
  </SheetTrigger>
  <SheetContent side="left" className="w-[300px] max-w-[85vw] gap-0 p-0 pt-11">
    {brand}
    <MobileAreaGrid /> {/* areas, 2 columns, the user's order */}
    <SessionSidebar /> {/* the conversations, scrolls on its own */}
  </SheetContent>
</Sheet>
```

- **Areas are a two-column grid** (`MobileAreaGrid`, `src/components/layout/mobile-areas.tsx`):
  icon + `mobileLabel ?? label`, active one on `bg-accent` with the icon in
  `text-primary` and `aria-current="page"`
- **Conversations under them** (`SessionSidebar`), in a `min-h-0 flex-1` box so
  the grid keeps its height and only the list scrolls
- **Route-aware:** app pages list the user's visible layout with an extra
  **Admin** item for admins; inside `/admin/*` it lists `ADMIN_NAV_ITEMS`
  (filtered by permission) plus a **Dashboard** item as the way back
- **One drawer, two triggers:** the bar's, and the chat header's `PanelLeft`
  (`MobileSessionSheet`), so the chat and the rest of the app open the same
  surface
- **A view with its own header keeps the bar out** on a phone
  (`hasOwnHeader()` in `src/lib/navigation/full-bleed-views.ts`): an open chat
  and a coder chat bring their own header and the composer owns the bottom edge,
  so send, attach and the microphone never sit one tap from an area
- **Titles are real text.** The drawer's links carry their names, so
  `e2e/sidebar-nav.spec.ts` reads the order from the labels rather than icons.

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

- **The nav is a floating bar** one gutter from the window edge, at every width.
- **Active state = accent fill + orange line.** Never a `bg-white/N` tint.
- **An icon never stands alone without a name.** `aria-label` and `title` carry it below `xl`.
- **An area with pages opens a menu.** Never a second navigation column.
- **Mobile has no bottom bar.** The bar plus one drawer, opened from the bar and from a chat's header.
- **A composer owns the bottom edge.** An open chat hides the bar on a phone, so nothing is one mistap from send.

## Common Mistakes

| Mistake                                 | Fix                                               |
| --------------------------------------- | ------------------------------------------------- |
| A bottom nav bar on a phone             | The bar's drawer (`mobile-nav-sheet.tsx`)         |
| Active item without orange bar          | `before:` pseudo-element tick (3px, `bg-primary`) |
| `bg-white/N` nav fills                  | `bg-accent` / `hover:bg-accent/60`                |
| Icon without a name below `xl`          | `aria-label` + `title` on the item                |
| A second nav column for an area's pages | A DropdownMenu on the area's item                 |
| Version text in body font               | The wordmark's 9.5px label, `0.14em` tracking     |
