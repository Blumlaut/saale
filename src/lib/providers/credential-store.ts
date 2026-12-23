/**
 * Pi's credential storage, backed by Saale's database.
 *
 * Pi owns the auth semantics for every provider it knows: its `login()` flows
 * collect whatever a provider needs (an API key, extra account values, OAuth
 * tokens), `resolve()` turns the stored credential into request auth, and OAuth
 * tokens are refreshed through the store, under a per-provider lock. Saale
 * supplies the storage and never decides what a credential contains, so adding
 * a provider to Pi adds it to Saale unchanged.
 *
 * A credential is stored as one encrypted JSON blob (`encryptedCredential`).
 * Rows written before this existed hold a bare API key (`encryptedKey`, still
 * used by Saale's own OpenAI-compatible endpoint), and are read as an
 * api-key credential so an existing key keeps working.
 *
 * Scope: a user reads their own credential and otherwise inherits the global
 * (admin) one; writes always land in the writer's own scope.
 */

import type {
  ApiKeyCredential,
  Credential,
  CredentialInfo,
  CredentialStore,
  OAuthCredential,
} from "@earendil-works/pi-ai";
import { z } from "zod";

import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { withRefreshLock } from "@/lib/refresh-lock";
import { newId } from "@/lib/ids";

/** Which of Saale's two credential scopes a runtime reads and writes. */
export type ProviderScope = { kind: "user"; userId: string } | { kind: "global" };

const apiKeyCredentialSchema = z.object({
  type: z.literal("api_key"),
  key: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

/**
 * OAuth credentials carry provider-defined extras (an issued client id, a
 * Copilot token, …) that Pi reads back after a refresh, so unknown keys must
 * survive a round trip.
 */
const oauthCredentialSchema = z.looseObject({
  type: z.literal("oauth"),
  refresh: z.string(),
  access: z.string(),
  expires: z.number(),
});

const credentialSchema = z.union([apiKeyCredentialSchema, oauthCredentialSchema]);

/** Parse a stored credential. Malformed input is reported and treated as absent. */
export function parseCredential(value: unknown, context: string): Credential | undefined {
  const parsed = credentialSchema.safeParse(value);
  if (!parsed.success) {
    console.error(`Stored credential for ${context} is malformed; treating it as absent.`);
    return undefined;
  }
  const credential = parsed.data;
  if (credential.type === "api_key") {
    const apiKey: ApiKeyCredential = { type: "api_key" };
    if (credential.key !== undefined) apiKey.key = credential.key;
    if (credential.env !== undefined) apiKey.env = credential.env;
    return apiKey;
  }
  const oauth: OAuthCredential = {
    ...credential,
    type: "oauth",
    refresh: credential.refresh,
    access: credential.access,
    expires: credential.expires,
  };
  return oauth;
}

/** The credential columns of a `provider_api_key` row. */
interface CredentialRow {
  provider: string;
  encryptedKey: string;
  encryptedCredential: string | null;
}

const CREDENTIAL_COLUMNS = {
  provider: true,
  encryptedKey: true,
  encryptedCredential: true,
} as const;

/** The `userId` column value for a scope (null = the global configuration). */
function scopeUserId(scope: ProviderScope): string | null {
  return scope.kind === "global" ? null : scope.userId;
}

/** Decrypt one row into a credential. Never throws. a broken row reads as absent. */
function decodeCredential(row: CredentialRow): Credential | undefined {
  const context = `provider ${row.provider}`;

  if (row.encryptedCredential) {
    try {
      return parseCredential(JSON.parse(decrypt(row.encryptedCredential)), context);
    } catch (err) {
      console.error(`Failed to decrypt the credential for ${context}:`, err);
      return undefined;
    }
  }

  try {
    const key = decrypt(row.encryptedKey);
    return key ? { type: "api_key", key } : undefined;
  } catch (err) {
    console.error(`Failed to decrypt the API key for ${context}:`, err);
    return undefined;
  }
}

/**
 * Provider credentials shared by every model runtime in this process.
 *
 * A credential write drains the owner's pooled runtimes; the chains here make
 * sure two runtimes writing the same provider in one process still see each
 * other's row. Across processes the Redis lock in `modify`/`delete` serializes
 * the read-modify-write, so a rotating OAuth refresh token is never spent twice.
 */
const providerQueues = new Map<string, Promise<void>>();

function enqueueProviderWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = providerQueues.get(key) ?? Promise.resolve();
  const queued = (async () => {
    await previous.catch(() => undefined);
    return task();
  })();
  const tail = queued.then(
    () => undefined,
    () => undefined,
  );
  providerQueues.set(key, tail);
  void tail.then(() => {
    if (providerQueues.get(key) === tail) providerQueues.delete(key);
  });
  return queued;
}

/** How long a runtime trusts its snapshot of provider rows before re-reading. */
const SNAPSHOT_TTL_MS = 5_000;

function scopeLabel(scope: ProviderScope): string {
  return scope.kind === "global" ? "global" : `user:${scope.userId}`;
}

/**
 * The Pi credential store for one scope.
 *
 * Reads are served from a per-instance snapshot of the scope's rows, refreshed
 * after a short TTL: building a model runtime asks for a credential once per
 * provider, and that must not become a query per provider. Writes go through
 * `modify`/`delete` (the only mutation paths Pi uses), re-read the row under a
 * cross-process lock and keep the snapshot in step.
 */
export function createProviderCredentialStore(scope: ProviderScope): CredentialStore {
  const userId = scopeUserId(scope);
  const scopeKey = scopeLabel(scope);
  /** provider id → credential (undefined value = absent). */
  let snapshot: Map<string, Credential | undefined> | null = null;
  let snapshotLoadedAt = 0;
  // a runtime build reads a credential per provider all at once; parallel
  // readers share the in-flight load instead of each stampeding the table
  let pendingSnapshot: Promise<Map<string, Credential | undefined>> | null = null;

  async function loadRows(): Promise<CredentialRow[]> {
    const own = await prisma.providerApiKey.findMany({
      where: { userId },
      select: CREDENTIAL_COLUMNS,
    });
    // A user inherits the global configuration for providers they have not
    // configured themselves.
    if (userId === null) return own;

    const ownProviders = new Set(own.map((row) => row.provider));
    const global = await prisma.providerApiKey.findMany({
      where: { userId: null },
      select: CREDENTIAL_COLUMNS,
    });
    return [...own, ...global.filter((row) => !ownProviders.has(row.provider))];
  }

  async function loadSnapshot(): Promise<Map<string, Credential | undefined>> {
    if (snapshot && Date.now() - snapshotLoadedAt < SNAPSHOT_TTL_MS) return snapshot;
    if (!pendingSnapshot) {
      pendingSnapshot = loadRows()
        .then((rows) => {
          snapshot = new Map(rows.map((row) => [row.provider, decodeCredential(row)]));
          snapshotLoadedAt = Date.now();
          return snapshot;
        })
        .finally(() => {
          // a failed load is not remembered; the next read queries again
          pendingSnapshot = null;
        });
    }
    return pendingSnapshot;
  }

  /** Re-read the scope's rows and return one provider's credential. */
  async function loadCurrent(providerId: string): Promise<Credential | undefined> {
    const rows = await loadRows();
    snapshot = new Map(rows.map((row) => [row.provider, decodeCredential(row)]));
    snapshotLoadedAt = Date.now();
    const row = rows.find((entry) => entry.provider === providerId);
    return row ? decodeCredential(row) : undefined;
  }

  function remember(providerId: string, credential: Credential | undefined): void {
    snapshot?.set(providerId, credential);
  }

  /**
   * Store one credential, in the writer's own scope.
   *
   * The global scope has no compound-unique lookup (Prisma models `userId` as a
   * plain string there), so it reads the single row by its columns first.
   */
  async function writeCredential(providerId: string, credential: Credential) {
    const encryptedCredential = encrypt(JSON.stringify(credential));

    if (userId === null) {
      const existing = await prisma.providerApiKey.findFirst({
        where: { userId: null, provider: providerId },
        select: { id: true },
      });
      await (existing
        ? prisma.providerApiKey.update({
            where: { id: existing.id },
            data: { encryptedCredential },
          })
        : prisma.providerApiKey.create({
            data: {
              id: newId(),
              userId: null,
              provider: providerId,
              encryptedKey: encrypt(""),
              encryptedCredential,
            },
          }));
      return;
    }

    await prisma.providerApiKey.upsert({
      where: { userId_provider: { userId, provider: providerId } },
      create: {
        id: newId(),
        userId,
        provider: providerId,
        encryptedKey: encrypt(""),
        encryptedCredential,
      },
      update: { encryptedCredential },
    });
  }

  return {
    async read(providerId) {
      const credentials = await loadSnapshot();
      return credentials.get(providerId);
    },

    async list() {
      const credentials = await loadSnapshot();
      const entries: CredentialInfo[] = [];
      for (const [providerId, credential] of credentials) {
        if (credential) entries.push({ providerId, type: credential.type });
      }
      return entries;
    },

    modify(providerId, fn) {
      const queueKey = `${scopeKey}:${providerId}`;
      return enqueueProviderWrite(queueKey, () =>
        withRefreshLock(`provider-credential:${queueKey}`, async () => {
          // Re-read inside the lock: another runtime may have refreshed or
          // signed in since this store's snapshot was taken.
          const current = await loadCurrent(providerId);
          remember(providerId, current);
          const next = await fn(current);
          // `undefined` leaves the entry unchanged (Pi's contract).
          if (next === undefined) return current;

          await writeCredential(providerId, next);
          remember(providerId, next);
          return next;
        }),
      );
    },

    delete(providerId) {
      const queueKey = `${scopeKey}:${providerId}`;
      return enqueueProviderWrite(queueKey, () =>
        withRefreshLock(`provider-credential:${queueKey}`, async () => {
          await prisma.providerApiKey.deleteMany({ where: { userId, provider: providerId } });
          (await loadSnapshot()).delete(providerId);
        }),
      );
    },
  };
}
