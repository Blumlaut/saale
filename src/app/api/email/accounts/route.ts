import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { createMailboxRefreshJob } from "@/lib/email/auto-sync";
import { syncEmailAccount } from "@/lib/email/sync";
import { newId } from "@/lib/ids";

/**
 * How long the create request waits for the first mailbox sync.
 *
 * A server that accepts the connection and then stalls (Gmail throttles
 * repeated bad logins, sometimes for minutes) would otherwise hold the HTTP
 * response open for the whole time. The account's refresh job picks the sync
 * up either way, and a failed one is recorded on the account itself.
 */
const INITIAL_SYNC_TIMEOUT_MS = 15_000;

/**
 * Resolve with the promise's value, or null once the budget runs out.
 * A rejection propagates: a sync that blows up is a failure to report, not a
 * "still running".
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * GET /api/email/accounts. List user's email accounts
 *
 * `?includeFolders=true` adds the folders the account's messages sit in. The
 * scan behind it reads every message of the account, and the nav asks for this
 * list on every page, so it is opt-in.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const includeFolders = new URL(request.url).searchParams.get("includeFolders") === "true";

  const accounts = await prisma.emailAccount.findMany({
    where: { userId: authResult.user.id },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      email: true,
      imapHost: true,
      imapPort: true,
      imapSecure: true,
      smtpHost: true,
      smtpPort: true,
      smtpSecure: true,
      enabled: true,
      lastSyncedAt: true,
      lastSyncError: true,
      lastSyncErrorAt: true,
      cachedFolders: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: { messages: true },
      },
      ...(includeFolders
        ? {
            messages: {
              select: {
                folder: true,
              },
              distinct: ["folder" as const],
            },
          }
        : {}),
    },
  });

  return NextResponse.json({
    accounts: accounts.map(
      (a: {
        id: string;
        email: string;
        imapHost: string;
        imapPort: number;
        imapSecure: boolean;
        smtpHost: string;
        smtpPort: number;
        smtpSecure: boolean;
        enabled: boolean;
        lastSyncedAt: Date | null;
        lastSyncError: string | null;
        lastSyncErrorAt: Date | null;
        cachedFolders: unknown;
        createdAt: Date;
        updatedAt: Date;
        _count: { messages: number };
        messages?: { folder: string }[];
      }) => ({
        id: a.id,
        email: a.email,
        imapHost: a.imapHost,
        imapPort: a.imapPort,
        imapSecure: a.imapSecure,
        smtpHost: a.smtpHost,
        smtpPort: a.smtpPort,
        smtpSecure: a.smtpSecure,
        enabled: a.enabled,
        lastSyncedAt: a.lastSyncedAt?.toISOString(),
        lastSyncError: a.lastSyncError,
        lastSyncErrorAt: a.lastSyncErrorAt?.toISOString() ?? null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
        messageCount: a._count.messages,
        folders: a.messages?.map((m) => m.folder) ?? [],
        remoteFolders: (a.cachedFolders as string[]) ?? [],
      }),
    ),
  });
}

/**
 * POST /api/email/accounts. Create a new email account
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const body = await request.json();
  const { email, imapHost, imapPort, imapSecure, smtpHost, smtpPort, smtpSecure, password } = body;

  // Validate required fields
  if (!email || !imapHost || !smtpHost || !password) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  const encryptedPassword = encrypt(password);

  const account = await prisma.emailAccount.create({
    data: {
      id: newId(),
      userId: authResult.user.id,
      email,
      imapHost,
      imapPort: imapPort ?? 993,
      imapSecure: imapSecure ?? true,
      smtpHost,
      smtpPort: smtpPort ?? 465,
      smtpSecure: smtpSecure ?? true,
      encryptedPassword,
    },
  });

  // Create the recurring mailbox refresh job for this account
  await createMailboxRefreshJob(authResult.user.id, account.id);

  // Run initial full sync (lastSyncedAt is null, so syncEmailAccount does a full sync)
  const syncResult = await withTimeout(syncEmailAccount(account.id), INITIAL_SYNC_TIMEOUT_MS);

  return NextResponse.json({
    account: {
      id: account.id,
      email: account.email,
      enabled: account.enabled,
      createdAt: account.createdAt.toISOString(),
    },
    sync: syncResult
      ? {
          newMessages: syncResult.newMessages,
          updatedMessages: syncResult.updatedMessages,
          errors: syncResult.errors,
        }
      : { pending: true },
  });
}
