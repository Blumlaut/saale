import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { listPluginTools } from "@/lib/pi/plugins";

/**
 * GET /api/plugins/tools — the tools the enabled plugins register, so the
 * Tools settings can list an approval policy for each one.
 */
export const GET = withSession(async () => {
  try {
    return NextResponse.json({ tools: await listPluginTools() });
  } catch (err) {
    console.error("Failed to list plugin tools:", err);
    return NextResponse.json({ error: "Failed to read the plugins" }, { status: 500 });
  }
});
