import { AdminAreaShell } from "@/components/layout/sectioned-area-shell";

export default function AdminModelsLayout({ children }: { children: React.ReactNode }) {
  return <AdminAreaShell href="/admin/models">{children}</AdminAreaShell>;
}
