# Layout

## Dashboard Shell

The dashboard is a **fixed-height app shell** — `h-dvh overflow-hidden` on the root. The body/viewport **never scrolls**; all scrolling is internal to panels. Pages are built from the shared `Page` components (`src/components/layout/page.tsx`): `Page`, `PageActions`, `PageAction`, `PageStatus`, `PageSection`, `PageScroll`, `PageTabStrip`.

The flex containment chain: `h-full` (page) → `flex flex-col` → optional pinned action row (`shrink-0`) → content (`flex-1 min-h-0 overflow-hidden`) → scroll area (`flex-1 overflow-y-auto`) → footer (`shrink-0`).

### No page titles — the content owns the toolbar

Pages never render a page title (no title text, no subtitle, no title+action rows) — the nav already names the page and the row is wasted space. Instead:

- **List/content pages:** a single full-height `GlassPanel` (`flex h-full flex-col overflow-hidden border-0`) in a `<Page className="gap-0">`. Its **first row is `<PageActions>`**: actions on the right as `<PageAction>` (icon on a phone, label at `md:`), functional context (date range, account switcher, search) on the left — never a bare page name. The body scrolls internally (`flex-1 min-h-0 overflow-y-auto`).
- **Form and settings pages:** the same single panel and the same `<PageActions>` row, with the groups of settings stacked inside it as `<PageSection>`s. Save is a `<PageAction label="Save">`, feedback is `<PageStatus>`.
- **Tab pages:** the `PageTabStrip` row IS the toolbar; actions go to its right.
- **Two-panel pages** (jobs, mail): the action goes in the first panel's `GlassPanelHeader` `action` slot.

### Structure

```
┌─────────────────────────────────────────────┐
│  Page Background (solid token)                 │
│  ┌─────────────────────────────────────┐    │
│  │  Floating Nav / Sidebar             │    │  ← margin from edge
│  │                                     │    │
│  │  ┌─────────────────────────────┐    │    │
│  │  │  Content Panel 1            │    │    │  ← gap-6 stacked
│  │  │                             │    │    │
│  │  └─────────────────────────────┘    │    │
│  │  ┌─────────────────────────────┐    │    │
│  │  │  Content Panel 2            │    │    │
│  │  │                             │    │    │
│  │  └─────────────────────────────┘    │    │
│  └─────────────────────────────────────┘    │
└─────────────────────────────────────────────┘
```

### Page Margins

| Breakpoint        | Margin | Classes |
| ----------------- | ------ | ------- |
| Desktop (≥1024px) | 24px   | `p-6`   |
| Tablet (≥768px)   | 20px   | `p-5`   |
| Mobile (<768px)   | 16px   | `p-4`   |

```tsx
// Dashboard layout wrapper
<main className="mx-auto max-w-[1600px] p-4 md:p-5 lg:p-6">{/* floating panels */}</main>
```

### Full-Bleed Views (the exception)

A view that _is_ the window — currently only **chat** — opts out of the page
margin **on phones**: its layout root carries `.full-bleed` and the shell drops
the gutter (see `globals.css`). The panels inside lose their radius
(`rounded-none md:rounded-2xl`) so the surface runs edge to edge instead of
sitting in a window of dead space, and the composer ends at the window's own
bottom edge, where the home indicator lives.

**Desktop keeps the console gutter and the rounded panels.** A wide window has
room for the floating nav _and_ the view, and a rounded card that touches the
window edge shows the page background in its corner nooks — so the view is a
card on desktop and a viewport on a phone. The nav never bleeds either way: the
bar keeps its gutter on phones and steps out of the way of a view with its own
header.

Full-bleed is for phone viewport views (streams, conversations, canvases) —
list, form and settings pages keep the standard page margins everywhere.

`e2e/chat-full-bleed.spec.ts` asserts both states — phones flush and square,
desktop inset with rounded panels — so a regression fails CI.

## Panel Layout

### Single Column (Default)

Most views are a single column of stacked panels:

```tsx
<div className="flex flex-col gap-6">
  <GlassPanel>...</GlassPanel>
  <GlassPanel>...</GlassPanel>
</div>
```

### Two Columns

Only when it adds clarity (comparison, master-detail). Independent cards keep the
24px gap in two columns as well — a grid of tiles reads as a set:

```tsx
<div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
  <GlassPanel>...</GlassPanel>
  <GlassPanel>...</GlassPanel>
</div>
```

### Master-Detail (side by side)

A list on the left, detail on the right, both filling the height: these are panes
of one view, so they sit **12px** apart (`gap-3`) instead of the 24px a stack of
panels gets. The chat view (`src/app/dashboard/chat/layout.tsx`) is the reference:
the panes are siblings in one `gap-3` row, each a full-height `GlassPanel` that
scrolls inside itself, and nothing else separates them.

```tsx
<div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
  <div className="min-h-0 shrink-0 md:w-96">
    <GlassPanel className="flex h-full min-h-0 flex-col overflow-hidden border-0">
      {/* list, its own scroll region */}
    </GlassPanel>
  </div>
  <div className="min-w-0 flex-1">
    <GlassPanel className="flex h-full min-h-0 flex-col overflow-hidden border-0">
      {/* detail, its own scroll region */}
    </GlassPanel>
  </div>
</div>
```

A resizable pane keeps that 12px as a margin beside the drag handle
(`md:ml-3`). A third pane joins the same row rather than starting a second one —
mail, the coder project view and the documents view all read this way — and it
appears at `lg`, where the row has room for three. Below that the first two panes
leave the third too narrow to read.

A pane that hides on a narrow window leaves a trigger on the pane that replaced
it (mail's list header opens its folder pane as a sheet), so nothing is reachable
only on a wide screen.

## Max Widths

Content panels should never stretch full width on large screens:

| Content Type         | Max Width         | Classes          |
| -------------------- | ----------------- | ---------------- |
| Reading (mail, chat) | 768px             | `max-w-3xl`      |
| Forms, settings      | 640px             | `max-w-2xl`      |
| Dashboard overview   | 1280px            | `max-w-[1280px]` |
| Full-width tables    | 100% of container | (no max-width)   |

## Spacing System

All spacing follows the 4px rhythm (Tailwind default scale):

| Context                   | Spacing | Classes |
| ------------------------- | ------- | ------- |
| Between stacked panels    | 24px    | `gap-6` |
| Between panes of one view | 12px    | `gap-3` |
| Inside panels             | 24px    | `p-6`   |
| Inside dense lists        | 16px    | `p-4`   |
| Between form fields       | 16px    | `gap-4` |
| Between related items     | 8px     | `gap-2` |
| Icon to text              | 8px     | `gap-2` |
| Tight grouping            | 4px     | `gap-1` |

## Responsive Behavior

| Element            | Desktop (≥768px)                             | Mobile (<768px)                    |
| ------------------ | -------------------------------------------- | ---------------------------------- |
| Panel layout       | 2-col if needed                              | Single column                      |
| Side-by-side panes | a second pane from `md:`, a third from `lg:` | one pane, the rest behind triggers |
| Navigation         | Floating top bar                             | Top bar + drawer                   |
| Page margins       | 20–24px                                      | 16px                               |
| Panel padding      | 24px                                         | 16px                               |
| Font sizes         | Scaled (clamp)                               | Scaled (clamp)                     |

### Responsive Pattern

```tsx
<div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
  {/* stacks on mobile/tablet, side-by-side on desktop */}
</div>
```

## Alignment

- **Left-aligned** text everywhere (no centered body text)
- **Centered** only for: empty states, auth pages, error pages
- **Right-aligned** only for: numerical values in tables, action buttons in form footers

## Common Mistakes

| Mistake                        | Fix                                                                       |
| ------------------------------ | ------------------------------------------------------------------------- |
| `h-dvh`/`h-screen` in a page   | The shell owns viewport height — use `h-full`                             |
| Page title / title+action row  | Content owns the toolbar — no title text at all                           |
| Page-level `overflow-y-auto`   | Use `<PageScroll>` — the only scroll region                               |
| Edge-to-edge panels            | Add page margins (`p-6`) — unless the view is full-bleed on phones (chat) |
| 3+ column grid                 | Reduce to 1 or 2 columns                                                  |
| `w-full` on content panels     | Use `max-w-3xl` or similar                                                |
| Inconsistent gaps              | Stacked panels: `gap-6`. Panes side by side: `gap-3`                      |
| Three columns squeezed at `md` | Show the third pane at `lg`; below that it is a sheet behind a trigger    |
| Centered body text             | Left-align everything                                                     |
| No responsive breakpoint       | Add `lg:` prefix for desktop-only layouts                                 |
