// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "@/components/layout/app-shell";
import { useSidebarNav } from "@/components/providers/sidebar-nav-provider";
import { resetSessionPermissionsCache } from "@/hooks/use-session-permissions";
import type { SidebarNavEntry } from "@/lib/navigation/sidebar-nav";

/**
 * The shell owns the providers the navs depend on.
 *
 * Regression guard: the admin layout used to render a nav without a
 * `SidebarNavProvider`, so every admin page threw "useSidebarNav must be used
 * within a SidebarNavProvider". The navigation is now the bar handed in as
 * `nav`; these tests render the real shell and assert that both it and the page
 * content can read the stored layout.
 */

const { routerMock } = vi.hoisted(() => ({
  routerMock: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/chat",
  useRouter: () => routerMock,
}));

/** Page content that reads the same layout the navigation renders. */
function LayoutProbe() {
  const { visibleItems, loading } = useSidebarNav();
  return (
    <p data-testid="probe">{loading ? "loading" : visibleItems.map((item) => item.id).join(" ")}</p>
  );
}

async function probeText(): Promise<string[]> {
  return (await screen.findAllByTestId("probe")).map((el) => el.textContent ?? "");
}

/** A regular account: no admin-panel grants. */
const USER_ACCESS = {
  role: "user",
  permissions: { admin: [], user: [], session: [] },
};

/** Answer the sidebar layout GET with a stored layout, and the session check. */
function mockStoredLayout(items: SidebarNavEntry[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/permissions")) {
        return new Response(JSON.stringify(USER_ACCESS), { status: 200 });
      }
      return new Response(JSON.stringify({ items }), { status: 200 });
    }),
  );
}

const STORED: SidebarNavEntry[] = [
  { id: "jobs", hidden: false },
  { id: "chat", hidden: false },
  { id: "tasks", hidden: true },
  { id: "settings", hidden: false },
];

beforeEach(() => {
  resetSessionPermissionsCache();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("AppShell", () => {
  it("gives the page the user's stored layout", async () => {
    mockStoredLayout(STORED);

    render(
      <AppShell nav={<div data-testid="desktop-nav" />}>
        <LayoutProbe />
      </AppShell>,
    );

    // Hidden items (tasks) stay out; unmentioned items keep their registry order.
    // One page, one set of state: the shell cannot mount it per breakpoint.
    const probes = await probeText();
    expect(probes).toEqual(["jobs chat settings coder mail contacts calendar infra"]);

    expect(screen.getByTestId("desktop-nav")).toBeInTheDocument();
  });

  it("falls back to the default layout when loading fails, and logs the failure", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/api/permissions")
          ? new Response(JSON.stringify(USER_ACCESS), { status: 200 })
          : new Response("{}", { status: 500 }),
      ),
    );

    render(
      <AppShell nav={<div />}>
        <LayoutProbe />
      </AppShell>,
    );

    // A nav is the only way out of a page, so it must never come up empty.
    await waitFor(() =>
      expect(probeText()).resolves.toEqual([
        "chat coder mail contacts calendar tasks jobs infra settings",
      ]),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to load sidebar navigation layout:",
      expect.anything(),
    );
    consoleError.mockRestore();
  });
});
