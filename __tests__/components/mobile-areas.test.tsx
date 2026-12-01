// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { SidebarNavProvider } from "@/components/providers/sidebar-nav-provider";
import { MobileAreaGrid } from "@/components/layout/mobile-areas";
import { resetSessionPermissionsCache } from "@/hooks/use-session-permissions";
import { BUILTIN_ROLES, mergeRolePermissions } from "@/lib/permissions/roles";

const { pathnameRef } = vi.hoisted(() => ({
  pathnameRef: { current: "/dashboard/chat" },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
}));

/** Answer the layout GET and the permissions check depending on the URL. */
function mockSession(role: string | null) {
  const fixtures = mockPermissions();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/permissions")) {
        return role
          ? new Response(JSON.stringify({ role, permissions: fixtures[role] }), { status: 200 })
          : new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }),
  );
}

/** The drawer's areas, in order. */
function labels(): string[] {
  const nav = screen.getByRole("navigation", { name: "Areas" });
  return [...nav.querySelectorAll("a")].map((link) => link.textContent?.trim() ?? "");
}

function renderGrid() {
  render(
    <SidebarNavProvider>
      <MobileAreaGrid />
    </SidebarNavProvider>,
  );
}

/** What /api/permissions would answer for a built-in role. */
function mockPermissions(): Record<string, ReturnType<typeof mergeRolePermissions>> {
  return Object.fromEntries(
    BUILTIN_ROLES.map((role) => [role.name, mergeRolePermissions(BUILTIN_ROLES, role.name)]),
  );
}

beforeEach(() => {
  pathnameRef.current = "/dashboard/chat";
  resetSessionPermissionsCache();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("MobileAreaGrid", () => {
  it("adds the Admin item for admins", async () => {
    mockSession("admin");
    renderGrid();

    // The stored layout first; the Admin item lands when the session resolves.
    await waitFor(() =>
      expect(labels()).toEqual([
        "Chat",
        "Projects",
        "Mail",
        "Contacts",
        "Calendar",
        "Tasks",
        "Jobs",
        "Servers",
        "Settings",
        "Admin",
      ]),
    );
  });

  it("shows no Admin item for regular users", async () => {
    mockSession("user");
    renderGrid();

    await waitFor(() => expect(labels()).toHaveLength(9));
    expect(labels()).not.toContain("Admin");
  });

  it("mirrors the admin sections inside the admin panel, with a way back", async () => {
    pathnameRef.current = "/admin/users";
    mockSession("admin");
    renderGrid();

    await waitFor(() =>
      expect(labels()).toEqual(["Models", "Users", "Roles", "Plugins", "Settings", "Dashboard"]),
    );

    const current = screen.getByRole("link", { name: "Users" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveAttribute("href", "/admin/users");
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/dashboard/chat",
    );
  });

  it("falls back to the dashboard areas when the permissions check fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/permissions")) return new Response("{}", { status: 500 });
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderGrid();

    await waitFor(() => expect(labels()).toHaveLength(9));
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to load session permissions:",
      expect.anything(),
    );
    consoleError.mockRestore();
  });
});
