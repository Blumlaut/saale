import { AdminAreaShell } from "@/components/layout/sectioned-area-shell";

export default function AdminPluginsLayout({ children }: { children: React.ReactNode }) {
  return <AdminAreaShell href="/admin/plugins">{children}</AdminAreaShell>;
}
