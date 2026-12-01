"use client";

/**
 * The viewport-sized root of an authenticated area. All scrolling is internal
 * to panels (see AGENTS.md), so the shell itself never scrolls.
 */
export function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <div className="dashboard-layout h-dvh overflow-hidden">{children}</div>;
}
