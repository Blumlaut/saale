import { redirect } from "next/navigation";
import { getRoleAccess } from "@/lib/permissions/check";
import { requireLayoutSession } from "@/lib/permissions/guards";
import { hasGrant } from "@/lib/permissions/roles";
import { SessionAccessProvider } from "@/hooks/use-session-permissions";
import { AppShell } from "@/components/layout/app-shell";
import { AdminNav } from "@/components/admin/admin-nav";
import { getWorkspaceName, workspaceMetadata } from "@/lib/branding/workspace";

// All admin pages require auth + admin access and redirect if unauthenticated
// no point prerendering them as static content.
export const dynamic = "force-dynamic";
export const generateMetadata = workspaceMetadata;

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { session } = await requireLayoutSession(() => "/auth/login");

  const access = await getRoleAccess(session.user.id);
  if (!hasGrant(access.permissions, "admin", "access")) {
    redirect("/dashboard/chat");
  }

  return (
    <SessionAccessProvider access={access}>
      <AppShell nav={<AdminNav workspaceName={await getWorkspaceName()} />}>{children}</AppShell>
    </SessionAccessProvider>
  );
}
