/**
 * Route guards for pages behind a feature or an admin slice.
 *
 * A hidden nav item is not access control: the URL is still reachable, so a
 * page the account may not use has to stop itself. The API routes behind it
 * check the same permission.
 */

import { redirect } from "next/navigation";
import { getSession, readPageRequest } from "@/lib/auth";
import { enforceTwoFactorSetup } from "@/lib/auth/two-factor-policy";
import { hasFeature, hasPermission, getRoleAccess, type RoleAccess } from "./check";
import { hasGrant } from "./roles";
import type { FeatureKey } from "./features";
import type { AdminAction } from "./statements";

async function currentUserId(): Promise<string | null> {
  return (await getSession())?.user?.id ?? null;
}

/**
 * The session a dashboard or admin layout renders for, past the two-factor gate.
 *
 * A signed-out visitor goes to whatever `loginTarget` names, given the path the
 * render was reached on.
 */
export async function requireLayoutSession(
  loginTarget: (path: string | null) => string,
): Promise<{ session: NonNullable<Awaited<ReturnType<typeof getSession>>> }> {
  const { session, path } = await readPageRequest();
  if (!session) redirect(loginTarget(path));
  await enforceTwoFactorSetup(session, path ?? "");
  return { session };
}

/** Send the caller back to chat unless their role holds this admin slice. */
export async function requireAdminSection(action: AdminAction): Promise<void> {
  const userId = await currentUserId();
  if (!userId || !(await hasPermission(userId, "admin", action))) {
    redirect("/dashboard/chat");
  }
}

/**
 * Send the caller back to chat unless their role holds one of these slices, and
 * hand back the grants so the page can show only the sections it may open.
 */
export async function requireAnyAdminSection(actions: readonly AdminAction[]): Promise<RoleAccess> {
  const userId = await currentUserId();
  const access = userId ? await getRoleAccess(userId) : null;
  const allowed =
    access !== null && actions.some((action) => hasGrant(access.permissions, "admin", action));
  if (!access || !allowed) {
    redirect("/dashboard/chat");
  }
  return access;
}

/** Send the caller back to chat unless the feature is switched on for them. */
export async function requireFeaturePage(feature: FeatureKey): Promise<void> {
  const userId = await currentUserId();
  if (!userId || !(await hasFeature(userId, feature))) {
    redirect("/dashboard/chat");
  }
}
