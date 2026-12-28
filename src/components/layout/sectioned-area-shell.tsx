"use client";

import { usePathname } from "next/navigation";
import { SectionPicker, type SectionPickerItem } from "@/components/layout/section-picker";
import { adminAreaLabel, adminSections, matchAdminSection } from "@/lib/navigation/admin-sections";

/**
 * Frame for an area whose sections sit in the desktop bar's menu: on a phone the
 * section picker takes its place above the content.
 */
export function SectionedAreaShell({
  areaLabel,
  sections,
  children,
}: {
  areaLabel: string;
  sections: readonly SectionPickerItem[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const fallback = sections[0];
  if (!fallback) throw new Error(`${areaLabel} has no sections`);

  const currentSection = matchAdminSection(sections, pathname) ?? fallback;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <SectionPicker
        areaLabel={areaLabel}
        current={currentSection}
        groups={[{ items: sections }]}
      />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * The frame for an admin area's pages: its label and sections come from the
 * registry, unless the area hands in the sections the account may open.
 */
export function AdminAreaShell({
  href,
  sections,
  children,
}: {
  href: string;
  sections?: readonly SectionPickerItem[];
  children: React.ReactNode;
}) {
  return (
    <SectionedAreaShell areaLabel={adminAreaLabel(href)} sections={sections ?? adminSections(href)}>
      {children}
    </SectionedAreaShell>
  );
}
