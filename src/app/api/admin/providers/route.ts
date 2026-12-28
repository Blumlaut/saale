import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { requirePermission } from "@/lib/auth";
import {
  deleteConfiguredProvider,
  listConfiguredProviders,
  providerOutcomeResponse,
  saveCustomEndpoint,
  saveCustomEndpointLimits,
} from "@/lib/providers/configured";

/**
 * GET /api/admin/providers. every provider Pi can talk to, and which of them
 * the global configuration has credentials for.
 */
export async function GET() {
  const authResult = await requirePermission("admin", "providers");
  if (!authResult.ok) return authResult.response;

  return NextResponse.json(await listConfiguredProviders({ userId: null }));
}

/**
 * POST /api/admin/providers. add a *global* OpenAI-compatible endpoint, or
 * update one that exists (its provider id in the body).
 *
 * Every other provider is configured by signing in to it
 * (`POST /api/admin/providers/login`), because Pi owns how those providers
 * authenticate.
 */
export async function POST(request: NextRequest) {
  const authResult = await requirePermission("admin", "providers");
  if (!authResult.ok) return authResult.response;

  return providerOutcomeResponse(await saveCustomEndpoint({ userId: null }, await request.json()));
}

/**
 * PATCH /api/admin/providers. Update a global endpoint's model defaults without
 * touching its API key (so the UI never has to re-submit a stored credential).
 */
export async function PATCH(request: NextRequest) {
  const authResult = await requirePermission("admin", "providers");
  if (!authResult.ok) return authResult.response;

  return providerOutcomeResponse(
    await saveCustomEndpointLimits({ userId: null }, await request.json()),
  );
}

/** DELETE /api/admin/providers. remove the global provider's credentials. */
export async function DELETE(request: NextRequest) {
  const authResult = await requirePermission("admin", "providers");
  if (!authResult.ok) return authResult.response;

  const { searchParams } = new URL(request.url);
  return providerOutcomeResponse(
    await deleteConfiguredProvider({ userId: null }, searchParams.get("provider")),
  );
}
