"use client";

import { usePathname } from "next/navigation";

import { useTextFieldFocus } from "@/hooks/use-text-field-focus";
import { barStepsAside } from "@/components/layout/mobile-nav";

/**
 * The viewport-sized root of an authenticated area. It marks itself while a
 * text field has focus so the bottom bar can step aside for the phone keyboard,
 * and on a view whose own composer owns the bottom edge (see globals.css).
 */
export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const typing = useTextFieldFocus();
  const aside = barStepsAside(usePathname());

  return (
    <div
      className="dashboard-layout h-dvh overflow-hidden"
      data-text-field-focus={typing}
      data-mobile-nav={aside ? "aside" : "shown"}
    >
      {children}
    </div>
  );
}
