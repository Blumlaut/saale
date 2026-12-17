import { test, expect, type Page } from "@playwright/test";

import { VIEWPORTS, gotoAndSettle, sessionContext } from "./utils";
import { DOCS_CHAT_ID, DOCS_PROJECT_ID, mockDocsProject } from "./coder-docs-mocks";
import { GITHUB_PROJECT_ID, mockGithubProject } from "./coder-issues-mocks";

/**
 * Mobile layout guardrails.
 *
 * Runs every dashboard/admin route at phone widths and asserts the app-shell
 * contract from AGENTS.md ("No External Scroll"):
 *
 *   1. The body/viewport never scrolls  all scrolling is internal.
 *   2. No element may extend past the right edge of the viewport unless it is
 *      contained by a scrollable ancestor (e.g. a swipe-scrollable tab strip).
 *   3. Visible tab strips must never be squeezed  triggers overflowing their
 *      own list means labels overlap and clip (the classic `w-full` tab bug).
 *   4. Content taller than the viewport must be reachable: after scrolling
 *      every internal scroll container, the last interactive element must be
 *      visible. A page without an internal scroll container fails this check.
 *
 * The suite runs against long-named content seeded through the real API
 * (`global-setup.ts`), so the layout is exercised with data that *would*
 * overflow if truncation/min-w-0 handling regressed.
 */

const DASHBOARD_PAGES = [
  "/dashboard/chat",
  "/dashboard/coder",
  "/dashboard/files",
  "/dashboard/mail",
  "/dashboard/contacts",
  "/dashboard/calendar",
  "/dashboard/tasks",
  "/dashboard/jobs",
  "/dashboard/jobs/automations",
  "/dashboard/infra",
  "/dashboard/settings",
  "/dashboard/settings/appearance",
  "/dashboard/settings/calendar",
  "/dashboard/settings/chats",
  "/dashboard/settings/email",
  "/dashboard/settings/integrations",
  "/dashboard/settings/memories",
  "/dashboard/settings/models",
  "/dashboard/settings/notifications",
  "/dashboard/settings/personality",
  "/dashboard/settings/profile",
  "/dashboard/settings/prompts",
  "/dashboard/settings/security",
  "/dashboard/settings/tools",
];

const ADMIN_PAGES = [
  "/admin/models/providers",
  "/admin/models/availability",
  "/admin/plugins/logs",
  "/admin/users/accounts",
  "/admin/users/workspaces",
  "/admin/users/usage",
  "/admin/roles",
  "/admin/plugins",
  "/admin/settings/chats",
  "/admin/settings/signups",
  "/admin/settings/sso",
  "/admin/settings/mail",
  "/admin/settings/features",
  "/admin/settings/shared-mcp",
  "/admin/settings/shared-prompts",
  "/admin/settings/coder",
  "/admin/settings/branding",
  "/admin/settings/telegram",
  "/admin/settings/search",
  "/admin/settings/voice",
];

/** Every route this spec measures: the dashboard and the admin pages. */
const PAGES: { path: string; prepare?: (page: Page) => Promise<void> }[] = [
  ...DASHBOARD_PAGES.map((path) => ({ path })),
  ...ADMIN_PAGES.map((path) => ({ path })),
  // A documents project is a page of its own, with a rail the seeded routes do
  // not have, and a document that takes the whole width.
  { path: `/dashboard/coder/${DOCS_PROJECT_ID}`, prepare: mockDocsProject },
  { path: `/dashboard/coder/${DOCS_PROJECT_ID}/${DOCS_CHAT_ID}`, prepare: mockDocsProject },
  {
    path: `/dashboard/coder/${DOCS_PROJECT_ID}?doc=projects/e2e-docs/q3-review.md`,
    prepare: mockDocsProject,
  },
  // A code project backed by a GitHub repository: its issue rail, and a thread
  // in the pane beside it.
  {
    path: `/dashboard/coder/${GITHUB_PROJECT_ID}`,
    prepare: async (page) => {
      await mockGithubProject(page);
    },
  },
  {
    path: `/dashboard/coder/${GITHUB_PROJECT_ID}?thread=issue-4`,
    prepare: async (page) => {
      await mockGithubProject(page);
    },
  },
  {
    path: `/dashboard/coder/${GITHUB_PROJECT_ID}?list=issues`,
    prepare: async (page) => {
      await mockGithubProject(page);
    },
  },
  {
    path: `/dashboard/coder/${GITHUB_PROJECT_ID}?list=pulls`,
    prepare: async (page) => {
      await mockGithubProject(page);
    },
  },
];

interface LayoutViolations {
  documentOverflow: boolean;
  offenders: string[];
  squeezedTabStrips: number;
  bodyScrolls: boolean;
  lastElementReachable: boolean;
  lastElementLabel: string | null;
  measured?: boolean;
}

async function measureLayout(page: Page): Promise<LayoutViolations> {
  return page.evaluate(() => {
    const innerW = window.innerWidth;
    const innerH = window.innerHeight;
    const doc = document.documentElement;

    const result: LayoutViolations = {
      documentOverflow: false,
      offenders: [],
      squeezedTabStrips: 0,
      bodyScrolls: false,
      lastElementReachable: true,
      lastElementLabel: null,
    };

    // 1. Document-level horizontal overflow (the shell clips, so scrollWidth
    //    alone misses clipped overflow  still worth asserting).
    result.documentOverflow = Math.max(doc.scrollWidth, document.body.scrollWidth) > innerW + 2;

    // 2. Elements extending past the right edge, unless contained by a
    //    scrollable ancestor (swipe-scrollable tab strips etc.).
    const isInsideScrollable = (el: Element): boolean => {
      let p = el.parentElement;
      while (p && p !== document.body) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") return true;
        p = p.parentElement;
      }
      return false;
    };
    const offenders: string[] = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > innerW + 2 && !isInsideScrollable(el)) {
        const cls = typeof el.className === "string" ? el.className : "";
        offenders.push(`${el.tagName.toLowerCase()}.${cls.slice(0, 40)}`);
        if (offenders.length >= 5) break;
      }
    }
    result.offenders = offenders;

    // 3. Visible tab strips must not be squeezed (scrollWidth > clientWidth
    //    means triggers overflow their own list → overlapping labels).
    //    base-ui renders a hidden measurement copy  ignore zero-size lists.
    result.squeezedTabStrips = [...document.querySelectorAll('[data-slot="tabs-list"]')].filter(
      (l) => {
        const r = l.getBoundingClientRect();
        return r.width > 0 && l.scrollWidth > l.clientWidth + 2;
      },
    ).length;

    // 4. The body must never scroll  scrolling is internal to panels.
    result.bodyScrolls = doc.scrollHeight > doc.clientHeight + 2;

    // 5. Reachability: bring the last interactive element into view and confirm
    //    it is fully visible. Pages whose content is clipped by an overflow-hidden
    //    ancestor without an internal scroll container fail here, since nothing
    //    can move the element into the viewport.
    const main = [...document.querySelectorAll("main")].find(
      (m) => m.getBoundingClientRect().width > 0,
    );
    if (main) {
      const interactives = [
        ...main.querySelectorAll("button, a, input, textarea, [role='tab']"),
      ].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const last = interactives[interactives.length - 1];
      if (last) {
        // Scrolling to it is what a thumb does; a page whose buttons all sit at
        // the top is reachable too.
        last.scrollIntoView({ block: "nearest" });
        const r = last.getBoundingClientRect();
        result.lastElementLabel = (
          last.textContent ??
          last.getAttribute("aria-label") ??
          last.tagName
        )
          .trim()
          .slice(0, 40);
        result.lastElementReachable = r.top >= -2 && r.bottom <= innerH + 2;
      }
    }

    return result;
  });
}

test.describe("mobile layout guardrails", () => {
  for (const { name, width, height } of VIEWPORTS) {
    for (const { path, prepare } of PAGES) {
      test(`${path} @ ${name}`, async ({ browser }) => {
        const ctx = await sessionContext(browser, { viewport: { width, height } });
        const page = await ctx.newPage();

        try {
          await prepare?.(page);
          const response = await gotoAndSettle(page, path, { quietNetwork: true });

          // A shell that throws in render still satisfies every measurement
          // below the error boundary is a well-behaved full-height panel. That
          // is how /admin/* shipped broken (missing sidebar provider → 500), so
          // assert the route itself rendered, and that nothing bounced us
          // elsewhere.
          expect(response?.status(), `${path}: responded ${response?.status()}`).toBeLessThan(400);
          expect(page.url(), `${path}: landed on ${page.url()}`).toContain(path);
          await expect(page.getByText("Something went wrong")).toHaveCount(0);

          const v = await measureLayout(page);

          expect(v.documentOverflow, `${path}: document overflows horizontally`).toBe(false);
          expect(
            v.offenders,
            `${path}: elements extend past viewport: ${v.offenders.join(", ")}`,
          ).toEqual([]);
          expect(v.squeezedTabStrips, `${path}: tab strip triggers are squeezed/overlapping`).toBe(
            0,
          );
          expect(v.bodyScrolls, `${path}: body scrolls  content must scroll inside a panel`).toBe(
            false,
          );
          expect(
            v.lastElementReachable,
            `${path}: last interactive element (${v.lastElementLabel}) unreachable  page lacks an internal scroll container`,
          ).toBe(true);
        } finally {
          await ctx.close();
        }
      });
    }
  }
});
