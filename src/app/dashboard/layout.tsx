import { AppShell } from "@/components/layout/app-shell";
import { FeaturesProvider } from "@/components/providers/features-provider";
import { loadUserFeatures } from "@/lib/permissions/feature-access";
import { getRoleAccess } from "@/lib/permissions/check";
import { requireLayoutSession } from "@/lib/permissions/guards";
import { SessionAccessProvider } from "@/hooks/use-session-permissions";
import { DashboardNav } from "@/components/layout/dashboard-nav";
import { ImpersonationBanner } from "@/components/layout/impersonation-banner";
import { loginPath } from "@/lib/auth/redirect";
import { getWorkspaceName, workspaceMetadata } from "@/lib/branding/workspace";

// All dashboard pages require auth and redirect if unauthenticated
// no point prerendering them as static content.
export const dynamic = "force-dynamic";
export const generateMetadata = workspaceMetadata;

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  // Signing in sends the visitor back here, prompt and all.
  const { session } = await requireLayoutSession((path) => loginPath(path ?? "/dashboard/chat"));

  // Read once per page: the screens that offer a feature's switches and tabs ask
  // the shell instead of asking the server again.
  const [features, access] = await Promise.all([
    loadUserFeatures(session.user.id),
    getRoleAccess(session.user.id),
  ]);

  return (
    <FeaturesProvider features={features}>
      <SessionAccessProvider access={access}>
        <AppShell
          nav={<DashboardNav workspaceName={await getWorkspaceName()} />}
          banner={<ImpersonationBanner />}
        >
          {children}
        </AppShell>
      </SessionAccessProvider>
    </FeaturesProvider>
  );
}
