/**
 * The HTTP answers the push routes give.
 */

import { NextResponse } from "next/server";

/** The 503 a push route answers with when the instance has no VAPID keys. */
export function pushNotConfiguredResponse(): NextResponse {
  return NextResponse.json(
    { error: "Push notifications are not configured on this instance" },
    { status: 503 },
  );
}
