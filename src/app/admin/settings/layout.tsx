import { AdminAreaShell } from "@/components/layout/sectioned-area-shell";
import { requireAdminSection } from "@/lib/permissions/guards";

export default async function AdminSettingsLayout({ children }: { children: React.ReactNode }) {
  await requireAdminSection("settings");
  return <AdminAreaShell href="/admin/settings">{children}</AdminAreaShell>;
}
