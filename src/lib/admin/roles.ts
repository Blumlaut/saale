/**
 * Grants a role manager may hand out.
 *
 * Nobody may grant more than they hold themselves, so a delegated role manager
 * cannot promote a role (or themselves) above their own reach.
 */

import { NextResponse } from "next/server";
import { getRoleAccess } from "@/lib/permissions/check";
import { hasGrant, type RolePermissions } from "@/lib/permissions/roles";

/** The first grant the caller does not hold, if any. */
export function ungrantableGrant(
  caller: RolePermissions,
  requested: RolePermissions,
): string | null {
  for (const resource of ["admin", "user", "session"] as const) {
    for (const action of requested[resource]) {
      if (!hasGrant(caller, resource, action)) return `${resource}:${action}`;
    }
  }
  return null;
}

/** The 403 for a grant the caller does not hold, or null when the grant is covered. */
export async function roleGrantRefusal(
  actorUserId: string,
  requested: RolePermissions,
): Promise<NextResponse | null> {
  const caller = await getRoleAccess(actorUserId);
  const excess = ungrantableGrant(caller.permissions, requested);
  if (!excess) return null;
  return NextResponse.json(
    { error: `Your role does not hold ${excess}, so it cannot grant it` },
    { status: 403 },
  );
}
