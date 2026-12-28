import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { testConnection } from "@/lib/infra/client";
import { ownsMachine } from "@/lib/infra/queries";
import { machineNotFound } from "@/lib/infra/route";

/**
 * POST /api/infra/machines/test-connection. Test SSH connectivity
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const { id } = body;

  if (!id) {
    return NextResponse.json({ error: "Machine ID is required" }, { status: 400 });
  }

  const machine = await ownsMachine(id, authResult.user.id);

  if (!machine) return machineNotFound();

  try {
    const result = await testConnection(id, authResult.user.id);

    return NextResponse.json({
      ok: result.ok,
      message: result.message,
      hostname: result.hostname ?? null,
    });
  } catch (err) {
    console.error("SSH connection test failed:", err);
    return NextResponse.json({
      ok: false,
      message: err instanceof Error ? err.message : "Connection test failed",
    });
  }
}
