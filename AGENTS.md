# Saale — Agent Rules

Production app, live data. Never lose it.

## Live data

Never write to a running instance's database for a screenshot, a demo or a UI
check. A rendered state comes from a throwaway database, from tests, or from a
component that takes its data as props.

Never delete or update a singleton row (`id: "global"`, `id: "default"`): such a
row is the instance's own configuration, not an artifact to clean up. When a
script must remove something it created, narrow the filter to that artifact.

Ask before any write that touches connection, credential, account or permission
state — and re-read the row first: "it was empty a moment ago" is not evidence
that it is empty now.

## Skills — load before the work

If you have no skills in your context, look one up: `ls .pi/skills`, then read the matching
`SKILL.md`.

| Area                                                    | File                                      |
| ------------------------------------------------------- | ----------------------------------------- |
| Migrations, any DB change                               | `.pi/skills/database-migrations/SKILL.md` |
| Any UI (pages, panels, forms, lists, modals, styling)   | `.pi/skills/saale-design/SKILL.md`        |
| Pi sessions, prompts, models, tools                     | `.pi/skills/pi-agent-usage/SKILL.md`      |
| E2E: the suite, and looking at a page without a harness | `.pi/skills/e2e-testing/SKILL.md`         |

Never edit `prisma.config.mjs` — it loads env; a change breaks deploys.

## Package manager

pnpm, with the version pinned by `packageManager` in `package.json`. Settings live in
`pnpm-workspace.yaml`: a new dependency's build script needs a line in `allowBuilds`, and
`patchedDependencies` holds the patches in `patches/` that make the pi packages loadable
from tsx. Bumping a patched package means regenerating its patch with `pnpm patch`.

## Investigate before using

Never assume an API, method or type exists: read the source, `dist/`, `index.d.ts`
or docs, or probe it (`node -e "import(...)"`). Trace bugs to the code, not to
the error string.

## Commits

- Commit before moving on. Subject ≤50 chars, imperative and descriptive (e.g. `add prisma schema for users and sessions`). Group related changes.
- **Run only checks relevant to changed code.** Prefer targeted tests over full suites.
  - Run eslint `--fix` on changed files; use `prettier --write` for `.md` and `e2e/` files.
  - Run `pnpm exec vitest run <specific test paths>` for tests covering changed behavior.
  - Run `pnpm exec tsc --noEmit` for any `.ts` or `.tsx` change. It is incremental and takes seconds, and eslint plus vitest do not typecheck.
- Never test untouched code, run the same check twice, or run the full suite just to be safe. Retest only when relevant code changes.
- Run `pnpm run check` only for broad or cross-cutting changes (e.g. shared primitives, Prisma schema, agent runtime), or when it's cheap.
- CI (`.github/workflows/checks.yml`) checks touched files and runs cached project-wide `tsc`. Add broader checks only when the change warrants them.
- Run `NODE_ENV=production pnpm run build` only when build behavior is affected. Development builds may fail prerendering `/_global-error` due to a known [Next.js issue](https://github.com/vercel/next.js/issues/86178).
- If a check cannot run, briefly state why.

## Never swallow errors

- Every `catch` logs with context: `console.error("Failed to save draft:", err)`.
  No empty `catch {}`, no `.catch(() => {})`, no fire-and-forget without a log.
- Early-exit guards (`if (!x) return;`) are not error handling — no log needed.

## User isolation — critical

- Every query carries the owner: `where: { id, userId }`, even for IDs fetched
  earlier in the same function. An ID alone is guessable.
- Raw SQL: `prisma.$queryRaw` / `Prisma.sql` templates only, never
  `$queryRawUnsafe` with interpolation.
- Tools: `userId` closes over in `createXxxTools(userId)`; jobs: use
  `task.userId` from the resolved task, never the runner's context.

## Code style

- TS strict. No `any`. No `@ts-ignore` without a comment saying why.
- `zod` for runtime validation, `TypeBox` for Pi tool schemas.
- Server components by default; `"use client"` only when needed.
- `@/` imports; no relative import climbing more than 2 levels.
- No hardcoded config: env var, config module, or named constant — never a
  literal timeout, URL, threshold or key.
- Error boundaries around user-facing components.

## Thin routes, shared helpers

- A route authenticates, validates, delegates to `src/lib/`, responds. Business
  logic lives in `src/lib/`.
- Same work in two places (DB writes, email, state) → one helper in `src/lib/`.
  Prefer a named `saveCompactionMessage()` over a copy-pasted Prisma call.

## Reuse before you write

A second copy of a helper, comparison, lookup or fetch sequence becomes one
function in `src/lib/<area>/` that both callers import. Read the copy you have
and keep the better version for both. Shared helpers a client imports stay
browser-safe (`src/lib/pi/commit-attribution.ts`). Merging would need a prop per
difference? Keep both and say so in the PR.

A route takes its auth through a wrapper: `withSession` /
`withChatSessionOwner` in `src/lib/chat/route.ts`, and the per-domain ones
beside them (`src/lib/{jobs,tasks,watchers,calendar,email,mcp}/route.ts`).

`pnpm run dup:report` lists clones per area in `.tmp/dup/`, `pnpm run dup:check`
fails past `.jscpd-budget.json` (in `check` and CI; lower it as dedupe lands).

## Tests

- Verify real behaviour with several inputs → expected outputs: API responses,
  auth, tool execution, parsing, scheduling, edge cases. No trivial tests.
- A new feature or non-trivial change gets a happy path and an edge case.
- A failing test: fix the code or the test. Never skip it.
- Tests follow code, not the other way around: write/adjust tests only for the
  change in hand, and run only the affected files. Do not run the whole suite
  unless the change is broad.

## UI

- Load the design skill first; it is authoritative. Invariants:
  the shell never scrolls the body (no `h-dvh`/`h-screen`/`calc(100vh…)` in
  pages, scroll regions are `flex-1 min-h-0 overflow-y-auto`); no page titles;
  pages are built from `src/components/layout/page.tsx`; overlays never scroll
  horizontally; chat is the one full-bleed view.
- Every view of server data follows its source: a list, rail, row or panel
  subscribes (`useChatsChanged`, `useFilesChanged`) and the write broadcasts
  (`broadcastChatsChanged`, `broadcastFilesChanged`), so a change elsewhere
  shows with no reload. A fetch that runs once on mount is a bug; the details
  are in `.pi/skills/saale-design/references/live-data.md`.
- Enforced at 375px and 320px by `e2e/mobile-overflow.spec.ts`,
  `e2e/modal-overflow.spec.ts`, `e2e/chat-full-bleed.spec.ts` and
  `__tests__/overlay-coverage.test.ts`. A new overlay goes in
  `e2e/modal-scenarios.ts`.

## Mobile-first

- Responsive by default: `px-4 md:px-6`, `text-sm md:text-base`,
  `grid-cols-1 md:grid-cols-2`. Never fixed padding above `px-4` without a `md:`.
- Fixed widths (`w-96`) only inside their own `overflow-x-auto` box; else
  `max-w-`/responsive.
- Row actions work without hover: `ROW_ACTION` from `@/lib/utils`; destructive
  ones live behind the row menu.
- A list reused in a side panel takes its `dense` variant (`FileBrowser` is the
  reference) and never nests `GlassPanelContent`.

## No nested interactive elements

`<button>` in `<button>`, `<Button>` inside a base-ui trigger
(`Popover`/`DropdownMenu`/`Sheet`/`Dialog` `Trigger` render `<button>`) or inside
`<Link>` — all invalid HTML and a hydration error. Use a styled `<span>` or the
Button's own `onClick`. Unsure? Inspect the DOM.

## The client boundary

Everything a `"use client"` module imports is bundled for the browser, so a
chain that reaches `@/lib/db` or a node builtin fails the image build. Keep the
browser-safe half of a module in one that imports no database (`src/lib/pi/
commit-attribution.ts` is the reference). `__tests__/client-boundary.test.ts`
follows every client entry and names the chain.

## Settings

- Declared once in `src/lib/settings/properties.ts` — key, columns, validation,
  `apply: "sessions"`. Tools and routes read that registry.
- Never write `prisma.appSettings` / `prisma.adminSettings`: use `setSetting()` /
  `applyUserSettingsPatch()` / `applyAdminSettingsPatch()` in
  `src/lib/settings/update.ts` (ESLint rejects a direct write).
- A new column needs one registry entry —
  `__tests__/lib/settings/properties.test.ts` fails otherwise. Categories,
  purposes, tools and sidebar items are derived: no work.
- Admin-scope writes are role-checked at the write path, not only in the tool.

## Agent tools

- `defineStructuredTool` (`src/lib/pi/tools/tool-result.ts`), never Pi's
  `defineTool`; always declare an `outputSchema`
  (`__tests__/lib/pi/tool-results.test.ts` enforces it). Depth and pitfalls:
  pi-agent-usage skill.

## Layout

`src/app` routes · `src/components` UI (`ui/` = shadcn) · `src/lib` logic ·
`src/hooks` · `src/types` · `src/server` server-only (API, DB) · `prisma` schema
and migrations · `__tests__` unit/integration · `e2e` Playwright.

## Docker

`docker compose up` — app + postgres + redis, hot reload.
`docker compose build --target production` — production image.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
