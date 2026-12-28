import { NextResponse } from "next/server";
import { getAuth } from "@/auth";
import { prisma } from "@/lib/db";
import { hasPermission } from "@/lib/permissions/check";
import type { PermissionResource } from "@/lib/permissions/statements";
import { headers } from "next/headers";
import { PATH_HEADER } from "@/lib/auth/redirect";

/**
 * Sanitize error messages for API responses.
 * Prevents leaking internal details (DB errors, stack traces, etc.) to clients.
 */
export function sanitizeError(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message;
    // Strip potential sensitive details (connection strings, file paths, SQL)
    return (
      msg
        .replace(/connection string.*$/i, "connection error")
        .replace(/\/home\/[^"]+/g, "/internal")
        .replace(/\/root\/[^"]+/g, "/internal")
        .replace(/at [^(]+\([^)]+\)/g, "")
        .trim()
        .slice(0, 200) || "An internal error occurred"
    );
  }
  return "An internal error occurred";
}

/**
 * Get the current session from API route context.
 * Returns null if not authenticated (caller should handle 401).
 */
export async function getSession() {
  const auth = await getAuth();
  return auth.api.getSession({ headers: await headers() });
}

/**
 * The session and the stamped path of this render, for a layout or a page that
 * has to send a signed-out visitor somewhere specific.
 */
export async function readPageRequest(): Promise<{
  session: Awaited<ReturnType<typeof getSession>>;
  path: string | null;
}> {
  const requestHeaders = await headers();
  return { session: await getSession(), path: requestHeaders.get(PATH_HEADER) };
}

/**
 * Require an authenticated session. Returns a 401 NextResponse if not authenticated.
 */
export async function requireSession(): Promise<
  { ok: true; user: { id: string; email?: string } } | { ok: false; response: NextResponse }
> {
  const session = await getSession();
  if (!session?.user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  return { ok: true, user: session.user };
}

/** The 401 or 404 an ownership check answers with. */
type OwnershipFailure = { ok: false; response: NextResponse };

/**
 * Look up a resource the signed-in user owns, or answer 401/404.
 *
 * The owner is part of the query, so an id belonging to another account reads
 * as absent. The caller's id rides along for the write that follows.
 */
async function findOwnedResource<T>(
  find: (userId: string) => Promise<T | null>,
  notFound: string,
): Promise<{ ok: true; resource: T; userId: string } | OwnershipFailure> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult;

  const resource = await find(authResult.user.id);
  if (!resource) {
    return { ok: false, response: NextResponse.json({ error: notFound }, { status: 404 }) };
  }

  return { ok: true, resource, userId: authResult.user.id };
}

type OwnerResult<K extends string, T> =
  ({ ok: true; userId: string } & Record<K, T>) | OwnershipFailure;

/** Build a `requireXOwner` check that answers with the row and the caller's id. */
function ownerCheck<K extends string, T>(
  key: K,
  find: (id: string, userId: string) => Promise<T | null>,
  notFound = "Not found",
) {
  return async (id: string): Promise<OwnerResult<K, T>> => {
    const owned = await findOwnedResource((userId) => find(id, userId), notFound);
    if (!owned.ok) return owned;
    return { ok: true, [key]: owned.resource, userId: owned.userId } as OwnerResult<K, T>;
  };
}

/** Build a `requireXOwner` check whose answer carries the row alone. */
function ownedRowCheck<K extends string, T>(
  key: K,
  find: (id: string, userId: string) => Promise<T | null>,
) {
  return async (id: string): Promise<({ ok: true } & Record<K, T>) | OwnershipFailure> => {
    const owned = await findOwnedResource((userId) => find(id, userId), "Not found");
    if (!owned.ok) return owned;
    return { ok: true, [key]: owned.resource } as { ok: true } & Record<K, T>;
  };
}

/** Require an email account owned by the current user; 401/404 otherwise. */
export const requireAccountOwner = ownedRowCheck("account", (accountId, userId) =>
  prisma.emailAccount.findFirst({ where: { id: accountId, userId } }),
);

/** Require a calendar account owned by the current user; 401/404 otherwise. */
export const requireCalendarAccountOwner = ownedRowCheck("account", (accountId, userId) =>
  prisma.calendarAccount.findFirst({ where: { id: accountId, userId } }),
);

/** Require a chat session owned by the current user; 401/404 otherwise. */
export const requireChatSessionOwner = ownerCheck("session", (sessionId, userId) =>
  prisma.chatSession.findFirst({ where: { id: sessionId, userId } }),
);

/** Require a memory owned by the current user; 401/404 otherwise. */
export const requireMemoryOwner = ownerCheck(
  "memory",
  (memoryId, userId) => prisma.memory.findFirst({ where: { id: memoryId, userId } }),
  "Memory not found",
);

/** Require a calendar event owned by the current user (via calendar -> account); 401/404 otherwise. */
export const requireCalendarEventOwner = ownerCheck("event", (eventId, userId) =>
  prisma.calendarEvent.findFirst({
    where: { id: eventId, calendar: { account: { userId } } },
  }),
);

/** Require a calendar owned by the current user (via account); 401/404 otherwise. */
export const requireCalendarOwner = ownerCheck("calendar", (calendarId, userId) =>
  prisma.calendar.findFirst({ where: { id: calendarId, account: { userId } } }),
);

/** Require a calendar subscription owned by the current user; 401/404 otherwise. */
export const requireCalendarSubscriptionOwner = ownerCheck(
  "subscription",
  (subscriptionId, userId) =>
    prisma.calendarSubscription.findFirst({ where: { id: subscriptionId, userId } }),
);

/** Require a queue job owned by the current user; 401/404 otherwise. */
export const requireJobOwner = ownerCheck("job", (jobId, userId) =>
  prisma.queueTask.findFirst({ where: { id: jobId, userId } }),
);

/** Require an email message owned by the current user (via account); 401/404 otherwise. */
export const requireEmailMessageOwner = ownerCheck("message", (messageId, userId) =>
  prisma.emailMessage.findFirst({ where: { id: messageId, account: { userId } } }),
);

/** Require a task owned by the current user; 401/404 otherwise. */
export const requireTaskOwner = ownerCheck(
  "task",
  (taskId, userId) => prisma.task.findFirst({ where: { id: taskId, userId } }),
  "Task not found",
);

/**
 * Require a permission for the current session. Returns 401/403 on failure.
 */
export async function requirePermission(
  resource: PermissionResource,
  action: string,
): Promise<{ ok: true; user: { id: string } } | { ok: false; response: NextResponse }> {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult;
  if (!(await hasPermission(authResult.user.id, resource, action))) {
    return { ok: false, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { ok: true, user: { id: authResult.user.id } };
}
