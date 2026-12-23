/**
 * The state behind the GitHub App: what an admin saved, who authorized it, and
 * which tokens the workspace may use.
 *
 * `app-client.ts` is the requests; this is the bookkeeping around them.
 *
 * - **The app's own credential** is instance infrastructure, one row, encrypted
 *   at rest (the settings tables carry no secrets, which is why it is a model of
 *   its own). It exists only once an admin saved a set GitHub accepted: the
 *   save path reads `GET /app` with it, so a wrong app id or key is refused at
 *   the form instead of failing later inside a chat.
 * - **A user's authorization** (the `ghu_`/`ghr_` pair) is refreshed on use, so
 *   the eight-hour access token never expires under a command. A refresh that
 *   GitHub refuses keeps the row and records why: the card shows the linked
 *   account with the reason it needs reconnecting.
 * - **Installations** are synced from the user's own token, so a row is a fact
 *   about GitHub rather than something Saale assumed. Two Saale accounts that
 *   can reach the same organization share the installation and each has their
 *   own access row.
 * - **Installation tokens** are minted per use and cached in Redis until shortly
 *   before they expire. Narrowing happens here: the caller names the repository
 *   and permissions, and the token cannot exceed what the installation grants.
 *
 * Nothing in this module is wired into a request, a tool or a job yet — the
 * applier that switches a workspace between the two sources comes next.
 */

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import {
  REFRESH_LOCK_RETRY_MS,
  REFRESH_LOCK_WAIT_MS,
  RefreshLockBusyError,
  withRefreshLock,
} from "@/lib/refresh-lock";
import { getRedis } from "@/lib/redis";
import { missingGithubAppPermissions, type GithubAppPermission } from "./shared";
import {
  GithubApiError,
  createAppJwt,
  createInstallationToken,
  listInstallationRepositories,
  listInstallationRepositoryRefs,
  listInstallations,
  pollDeviceCode,
  readAppIdentity,
  readUserLogin,
  refreshUserTokens,
  requestDeviceCode,
  type GithubAppCredentials,
  type GithubDeviceCode,
  type GithubInstallationSummary,
  type GithubTokenScope,
  type GithubUserTokens,
} from "./app-client";
import { newId } from "@/lib/ids";

/** The single row that holds this instance's app. */
const GITHUB_APP_ID = "global";

/** A sign-in may wait this long for the user; GitHub expires the code at 15 minutes. */
const LOGIN_TTL_SECONDS = 15 * 60;

/** A refresh token is only usable for six months, so a flow never outlives it. */
const REFRESH_SKEW_MS = 5 * 60_000;

/** Installation tokens last an hour; a cached one is dropped a minute early. */
const TOKEN_CACHE_SKEW_MS = 60_000;

/** A poll is not repeated more often than the interval GitHub asked for. */
const POLL_FLOOR_MS = 1_000;

/**
 * Repository lists read in one sync.
 *
 * One request each, so a big account is not walked end to end on a card read.
 * A list that is not read keeps the value it had: GitHub is the authority on a
 * mint either way, and a stale entry only makes the picker show an old set.
 */
const MAX_REPOSITORY_SYNCS = 50;

/**
 * How long a read trusts the stored installations.
 *
 * The card asks for the status while a sign-in runs and whenever the tab is
 * looked at, so a sync per read would mean two GitHub calls per installation
 * every few seconds. A minute is short enough that an installation made in a
 * browser shows up on its own.
 */
const INSTALLATION_SYNC_TTL_SECONDS = 60;

/** An admin's complete credential set, before it is verified. */
export interface GithubAppInput {
  appId: string;
  clientId: string;
  clientSecret: string;
  /** PEM private key, downloaded from the app's settings page. */
  privateKey: string;
  adminUserId: string;
}

/** The app as the admin surface may read it: no secrets, ever. */
export interface GithubAppSummary {
  appId: string;
  clientId: string;
  slug: string;
  name: string;
  ownerLogin: string;
  permissions: Record<string, string> | null;
  /**
   * What the app was registered without, out of the permissions Saale works
   * with. Computed from `permissions`, so it is as fresh as the set next to it.
   */
  missingPermissions: GithubAppPermission[];
  enabled: boolean;
  updatedAt: Date;
}

/** A sign-in the card shows a code for. */
export interface GithubDeviceLogin {
  userCode: string;
  verificationUri: string;
  expiresAt: Date;
}

/** What one poll of a sign-in opened. */
export type GithubLoginPoll =
  | { state: "idle" }
  | { state: "pending"; login: GithubDeviceLogin }
  | { state: "slow-down"; login: GithubDeviceLogin }
  | { state: "expired" }
  | { state: "denied" }
  | { state: "authorized"; login: string };

/** A stored user token, ready to send. */
export interface GithubUserAccess {
  accessToken: string;
  login: string;
  /** Null when GitHub issued a token without an expiry. */
  expiresAt: Date | null;
}

/** One installation the account may use, as the card lists it. */
export interface GithubInstallationView {
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  /** Repositories it covers; null when it was granted every repository. */
  repositories: string[] | null;
  suspended: boolean;
}

/**
 * An installation plus the row id a token mint takes.
 *
 * The id is the internal one on purpose: GitHub's installation number is a
 * guessable integer, and the access check is what has to gate a mint.
 */
export interface GithubInstallationTarget extends GithubInstallationView {
  rowId: string;
}

/** The whole connection, as the card renders it. */
export interface GithubAppStatus {
  /** An admin saved a credential set and left it switched on. */
  configured: boolean;
  /** The app's slug, for the install link GitHub hosts. */
  slug: string | null;
  /** The app's display name. */
  name: string | null;
  /** The permissions the app was registered with. */
  permissions: Record<string, string> | null;
  /** The account authorized the app, with why renewal failed when it did. */
  authorized: { login: string; expiresAt: Date | null; error: string | null } | null;
  installations: GithubInstallationView[];
}

/** A sign-in in flight, in Redis so a restart does not lose the code. */
interface StoredLogin extends GithubDeviceLogin {
  userId: string;
  deviceCode: string;
  intervalSeconds: number;
  /** When the next poll is allowed. */
  nextPollAt: string;
}

/** The app cannot be used: not saved, switched off, or GitHub refused it. */
export class GithubAppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubAppError";
  }
}

// ─── The app credential ─────────────────────────────────────────────────────

/** The saved credential set, decrypted, or null when none is saved. */
export async function readGithubAppCredentials(): Promise<
  (GithubAppCredentials & { enabled: boolean; slug: string }) | null
> {
  const row = await prisma.githubApp
    .findUnique({ where: { id: GITHUB_APP_ID } })
    .catch((err: unknown) => {
      console.error("Failed to read the GitHub App credentials:", err);
      return null;
    });
  if (!row) return null;

  try {
    return {
      appId: row.appId,
      clientId: row.clientId,
      clientSecret: decrypt(row.encryptedClientSecret),
      privateKey: decrypt(row.encryptedPrivateKey),
      enabled: row.enabled,
      slug: row.slug,
    };
  } catch (err) {
    console.error("Failed to decrypt the GitHub App credentials:", err);
    return null;
  }
}

/** The saved app as the admin surface shows it: metadata only. */
export async function readGithubAppSummary(): Promise<GithubAppSummary | null> {
  const row = await prisma.githubApp
    .findUnique({ where: { id: GITHUB_APP_ID } })
    .catch((err: unknown) => {
      console.error("Failed to read the GitHub App row:", err);
      return null;
    });
  if (!row) return null;

  const permissions = isStringRecord(row.permissions) ? row.permissions : null;

  return {
    appId: row.appId,
    clientId: row.clientId,
    slug: row.slug,
    name: row.name,
    ownerLogin: row.ownerLogin,
    permissions,
    missingPermissions: missingGithubAppPermissions(permissions),
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  };
}

/**
 * The app as the admin panel should show it, with the permissions GitHub has now.
 *
 * The stored set is only as fresh as the last save, and a permission is added on
 * GitHub's side rather than in Saale: without this read the panel would keep
 * reporting what the app was registered with, and an admin who just granted the
 * missing one would see the old verdict. One `GET /app` when the panel opens.
 */
export async function readGithubAppSummaryFresh(): Promise<GithubAppSummary | null> {
  const summary = await readGithubAppSummary();
  if (!summary) return null;
  // A `GET /app` without a permission set leaves the row alone, so the summary
  // reports what the row holds instead of claiming the app has none at all.
  const permissions = (await refreshGithubAppPermissions(summary)) ?? summary.permissions;
  return {
    ...summary,
    permissions,
    missingPermissions: missingGithubAppPermissions(permissions),
  };
}

/**
 * Save the credential set, after GitHub agreed it is the app it claims to be.
 *
 * Verifying here is the whole point of the form: an app id that does not match
 * the key, or a key GitHub cannot read, is refused now — not on the first push
 * of a chat that trusted the card.
 */
export async function saveGithubApp(input: GithubAppInput): Promise<GithubAppSummary> {
  const appId = input.appId.trim();
  const clientId = input.clientId.trim();
  const clientSecret = input.clientSecret.trim();
  const privateKey = input.privateKey.trim();

  if (!/^\d+$/.test(appId)) throw new GithubAppError("The app id is a number.");
  if (!clientId) throw new GithubAppError("The client id is required.");
  if (!clientSecret) throw new GithubAppError("The client secret is required.");
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) {
    throw new GithubAppError("The private key has to be the PEM file GitHub gave you.");
  }

  let identity: Awaited<ReturnType<typeof readAppIdentity>>;
  try {
    const jwt = await createAppJwt({ appId, privateKey });
    identity = await readAppIdentity(jwt);
  } catch (err) {
    console.error("GitHub did not accept the app credentials an admin saved:", err);
    if (err instanceof GithubApiError) {
      // A key this build cannot read is the admin's file, not GitHub refusing
      // it: say which of the two it is, so the form can be fixed on the spot.
      const unreadable = err.status === 0 && /private key/i.test(err.message);
      throw new GithubAppError(
        unreadable
          ? "The private key could not be read. Paste the complete .pem file GitHub generated, including the BEGIN and END lines."
          : `GitHub refused these credentials: ${err.message}. Check the app id and the private key.`,
      );
    }
    throw err;
  }

  // A JSON column takes a value or a database null, never `undefined`
  // (`exactOptionalPropertyTypes`), so an absent permissions map is left out.
  const permissions = identity.permissions
    ? { permissions: identity.permissions as Prisma.InputJsonValue }
    : {};

  const row = await prisma.githubApp.upsert({
    where: { id: GITHUB_APP_ID },
    create: {
      id: GITHUB_APP_ID,
      appId,
      clientId,
      encryptedClientSecret: encrypt(clientSecret),
      encryptedPrivateKey: encrypt(privateKey),
      slug: identity.slug,
      name: identity.name,
      ownerLogin: identity.ownerLogin,
      ...permissions,
      enabled: true,
      updatedByUserId: input.adminUserId,
    },
    update: {
      appId,
      clientId,
      encryptedClientSecret: encrypt(clientSecret),
      encryptedPrivateKey: encrypt(privateKey),
      slug: identity.slug,
      name: identity.name,
      ownerLogin: identity.ownerLogin,
      ...permissions,
      enabled: true,
      updatedByUserId: input.adminUserId,
    },
  });

  // The row is the answer. GitHub's verification is the freshest one there is,
  // so the form says what the app is missing while the admin is still on it —
  // and when GitHub sent no set, the row keeps what an earlier save stored, so
  // the answer has to be that rather than "none".
  const storedPermissions =
    identity.permissions ?? (isStringRecord(row.permissions) ? row.permissions : null);

  return {
    appId: row.appId,
    clientId: row.clientId,
    slug: row.slug,
    name: row.name,
    ownerLogin: row.ownerLogin,
    permissions: storedPermissions,
    missingPermissions: missingGithubAppPermissions(storedPermissions),
    enabled: row.enabled,
    updatedAt: row.updatedAt,
  };
}

/** The admin's switch. Off keeps the credentials for a switch back. */
export async function setGithubAppEnabled(enabled: boolean): Promise<void> {
  await prisma.githubApp.updateMany({ where: { id: GITHUB_APP_ID }, data: { enabled } });
}

/**
 * Forget the app entirely.
 *
 * Installations and their access rows go with it, and so does every stored user
 * token: a token that outlived its app is a credential nobody can revoke from
 * inside Saale. The authorization itself stays at GitHub, where the user removes
 * it under "Authorized GitHub Apps".
 */
export async function deleteGithubApp(): Promise<void> {
  await prisma.githubUserToken.deleteMany({});
  await prisma.githubInstallationAccess.deleteMany({});
  await prisma.githubInstallation.deleteMany({});
  await prisma.githubApp.deleteMany({ where: { id: GITHUB_APP_ID } });
}

/** The credential set, or the reason there is nothing to do. */
async function requireGithubApp(): Promise<GithubAppCredentials & { slug: string }> {
  const app = await readGithubAppCredentials();
  if (!app) {
    throw new GithubAppError(
      "This instance has no GitHub App. An admin has to add one before GitHub can be connected.",
    );
  }
  if (!app.enabled) {
    throw new GithubAppError("The GitHub App is switched off on this instance.");
  }
  return app;
}

// ─── Signing in ─────────────────────────────────────────────────────────────

/**
 * Open a sign-in and hand back the code the user types in a browser.
 *
 * The code lives in Redis, not in memory: a restarted server keeps the sign-in
 * the user is looking at, and a poll is only made when the interval GitHub named
 * has passed, so a card that asks every few seconds does not walk into
 * `slow_down`.
 */
export async function startGithubAppLogin(userId: string): Promise<GithubDeviceLogin> {
  const app = await requireGithubApp();
  const code: GithubDeviceCode = await requestDeviceCode(app.clientId);

  const login: StoredLogin = {
    userId,
    deviceCode: code.deviceCode,
    userCode: code.userCode,
    verificationUri: code.verificationUri,
    expiresAt: new Date(Date.now() + code.expiresInSeconds * 1000),
    intervalSeconds: code.intervalSeconds,
    nextPollAt: new Date(Date.now() + code.intervalSeconds * 1000).toISOString(),
  };

  await getRedis().set(loginKey(userId), JSON.stringify(login), "EX", LOGIN_TTL_SECONDS);
  return toDeviceLogin(login);
}

/**
 * One step of a sign-in, driven by whatever asks for the status.
 *
 * Returns `idle` when nothing is in flight, so a card that polls forever stays
 * quiet instead of erroring. A successful poll stores the token, syncs the
 * installations and forgets the code.
 */
export async function pollGithubAppLogin(userId: string): Promise<GithubLoginPoll> {
  const login = await readStoredLogin(userId);
  if (!login) return { state: "idle" };

  if (login.expiresAt.getTime() <= Date.now()) {
    await forgetGithubAppLogin(userId);
    return { state: "expired" };
  }

  if (new Date(login.nextPollAt).getTime() > Date.now()) {
    return { state: "pending", login: toDeviceLogin(login) };
  }

  const app = await requireGithubApp();
  const answer = await pollDeviceCode(app.clientId, login.deviceCode);

  switch (answer.state) {
    case "pending":
    case "slow-down": {
      // A slow_down adds the five seconds GitHub asks for, on top of the interval.
      const wait = login.intervalSeconds + (answer.state === "slow-down" ? 5 : 0);
      const next: StoredLogin = {
        ...login,
        nextPollAt: new Date(Date.now() + Math.max(wait * 1000, POLL_FLOOR_MS)).toISOString(),
      };
      await writeStoredLogin(userId, next);
      return { state: answer.state, login: toDeviceLogin(next) };
    }
    case "expired":
    case "denied":
      await forgetGithubAppLogin(userId);
      return { state: answer.state };
    case "authorized": {
      const tokens = answer.tokens;
      const stored = await storeUserTokens(userId, tokens);
      await forgetGithubAppLogin(userId);
      await syncGithubInstallations(userId, stored.access.accessToken).catch((err: unknown) => {
        console.error(`Failed to sync the GitHub installations of ${userId}:`, err);
      });
      return { state: "authorized", login: stored.login };
    }
  }
}

/** Drop a sign-in in flight; the code stops being polled. */
export async function forgetGithubAppLogin(userId: string): Promise<void> {
  await getRedis()
    .del(loginKey(userId))
    .catch((err: unknown) => {
      console.error(`Failed to forget the GitHub sign-in of ${userId}:`, err);
    });
}

/**
 * Sign out: forget the token and the installations this account could reach.
 *
 * The app stays authorized at GitHub — Saale has no way to withdraw that, and
 * pretending otherwise would be worse than saying where to do it.
 */
export async function signOutGithubApp(userId: string): Promise<void> {
  await forgetGithubAppLogin(userId);
  await prisma.githubUserToken.deleteMany({ where: { userId } });
  await prisma.githubInstallationAccess.deleteMany({ where: { userId } });
}

// ─── The user's token ───────────────────────────────────────────────────────

/** How long a failed renewal stays on the row before a read tries GitHub again. */
const REFRESH_RETRY_MS = 5 * 60_000;

/** A stored user token row, as the refresh path reads it. */
interface StoredUserToken {
  encryptedAccessToken: string;
  encryptedRefreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  login: string;
  refreshError: string | null;
  refreshErrorAt: Date | null;
}

/** Refreshes running in this process, so parallel callers share one. */
const refreshingUsers = new Map<string, Promise<GithubUserAccess | null>>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether the stored access token is still safe to send. */
function tokenIsFresh(row: StoredUserToken): boolean {
  return row.accessExpiresAt.getTime() - REFRESH_SKEW_MS > Date.now();
}

/** A failure recorded moments ago, so an expired grant is not re-asked on every read. */
function refreshRecentlyFailed(row: StoredUserToken): boolean {
  return Boolean(
    row.refreshError &&
    row.refreshErrorAt &&
    Date.now() - row.refreshErrorAt.getTime() < REFRESH_RETRY_MS,
  );
}

/** The access token in a stored row, or null when it cannot be decrypted. */
function storedAccess(userId: string, row: StoredUserToken): GithubUserAccess | null {
  try {
    return {
      accessToken: decrypt(row.encryptedAccessToken),
      login: row.login,
      expiresAt: row.accessExpiresAt,
    };
  } catch (err) {
    console.error(`Failed to decrypt the GitHub token of ${userId}:`, err);
    return null;
  }
}

/** The card's reason when GitHub refuses to renew the stored pair. */
function refreshFailureMessage(err: unknown): string {
  const reason = err instanceof Error ? err.message.trim() : "";
  return reason
    ? `GitHub refused to renew this connection: ${reason}`
    : "GitHub refused to renew this connection.";
}

/**
 * The user's access token, refreshed when it is about to expire.
 *
 * Refresh tokens are single use, so parallel callers share one refresh and a
 * Redis lock keeps two processes from spending the same token. A refusal keeps
 * the linked account and records why it needs reconnecting.
 */
export async function readGithubUserAccess(userId: string): Promise<GithubUserAccess | null> {
  const row = await prisma.githubUserToken
    .findUnique({ where: { userId } })
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub token of ${userId}:`, err);
      return null;
    });
  if (!row) return null;
  if (tokenIsFresh(row)) return storedAccess(userId, row);
  if (refreshRecentlyFailed(row)) return null;

  const running = refreshingUsers.get(userId);
  if (running) return running;

  const pending = refreshGithubUserToken(userId, row);
  refreshingUsers.set(userId, pending);
  return pending.finally(() => {
    if (refreshingUsers.get(userId) === pending) refreshingUsers.delete(userId);
  });
}

/**
 * Refresh the stored pair while holding the account's refresh lock.
 *
 * The row is read again inside the lock: another caller may have rotated the
 * pair while this one waited. A refusal records the reason on the row only
 * while it still holds the pair this call tried, leaving a newer pair alone.
 */
async function refreshGithubUserToken(
  userId: string,
  seen: StoredUserToken,
): Promise<GithubUserAccess | null> {
  try {
    return await withRefreshLock(`github-token-refresh:${userId}`, async () => {
      const row = await prisma.githubUserToken
        .findUnique({ where: { userId } })
        .catch((err: unknown) => {
          console.error(`Failed to read the GitHub token of ${userId}:`, err);
          return null;
        });
      if (!row) return null;
      if (row.encryptedRefreshToken !== seen.encryptedRefreshToken || tokenIsFresh(row)) {
        return storedAccess(userId, row);
      }
      if (refreshRecentlyFailed(row)) return null;

      if (row.refreshExpiresAt.getTime() <= Date.now()) {
        return recordRefreshFailure(
          userId,
          row,
          "GitHub's authorization has expired. Connect GitHub again.",
        );
      }

      let refreshToken: string;
      try {
        refreshToken = decrypt(row.encryptedRefreshToken);
      } catch (err) {
        console.error(`Failed to decrypt the GitHub refresh token of ${userId}:`, err);
        return recordRefreshFailure(
          userId,
          row,
          "The stored GitHub authorization could not be read. Connect GitHub again.",
        );
      }

      const app = await readGithubAppCredentials();
      if (!app) {
        console.error(`The GitHub App is gone, so ${userId} cannot refresh its token.`);
        return null;
      }

      try {
        const tokens = await refreshUserTokens({
          clientId: app.clientId,
          clientSecret: app.clientSecret,
          refreshToken,
        });
        return await rotateUserTokens(userId, row, tokens);
      } catch (err) {
        console.error(`GitHub refused to refresh the token of ${userId}:`, err);
        return recordRefreshFailure(userId, row, refreshFailureMessage(err));
      }
    });
  } catch (err) {
    if (!(err instanceof RefreshLockBusyError)) {
      console.error(`Failed to refresh the GitHub token of ${userId}:`, err);
      return null;
    }
    // Another process is refreshing this grant; wait for the pair it stores
    // instead of spending the same refresh token.
    const latest = await waitForRefreshedToken(userId, seen.encryptedRefreshToken);
    return latest ? storedAccess(userId, latest) : null;
  }
}

/**
 * Keep the account linked and say why its pair could not be renewed.
 *
 * The row is only written while it still holds the refresh token this attempt
 * used; a newer pair another caller stored stays untouched and is handed back
 * when it is healthy.
 */
async function recordRefreshFailure(
  userId: string,
  row: StoredUserToken,
  message: string,
): Promise<GithubUserAccess | null> {
  const recorded = await prisma.githubUserToken
    .updateMany({
      where: { userId, encryptedRefreshToken: row.encryptedRefreshToken },
      data: { refreshError: message, refreshErrorAt: new Date() },
    })
    .catch((err: unknown) => {
      console.error(`Failed to record the GitHub refresh failure of ${userId}:`, err);
      return { count: 0 };
    });
  if (recorded.count > 0) return null;

  const latest = await prisma.githubUserToken
    .findUnique({ where: { userId } })
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub token of ${userId}:`, err);
      return null;
    });
  if (!latest || latest.refreshError) return null;
  return storedAccess(userId, latest);
}

/**
 * Wait for the holder of another process's refresh to store its pair.
 *
 * Nothing is written here: the grant belongs to the holder, and a wait that
 * runs out leaves the stored row exactly where it was.
 */
async function waitForRefreshedToken(
  userId: string,
  staleEncryptedRefreshToken: string,
): Promise<StoredUserToken | null> {
  const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
  for (;;) {
    const row = await prisma.githubUserToken
      .findUnique({ where: { userId } })
      .catch((err: unknown) => {
        console.error(`Failed to read the GitHub token of ${userId}:`, err);
        return null;
      });
    if (!row) return null;
    if (row.encryptedRefreshToken !== staleEncryptedRefreshToken) return row;
    if (Date.now() >= deadline) return null;
    await delay(REFRESH_LOCK_RETRY_MS);
  }
}

/**
 * Store a refreshed pair only while the row still holds the token it replaced.
 *
 * A fresh sign-in or another process's refresh may have stored a newer pair
 * while the request was in flight; that pair wins.
 */
async function rotateUserTokens(
  userId: string,
  seen: StoredUserToken,
  tokens: GithubUserTokens,
): Promise<GithubUserAccess | null> {
  const updated = await prisma.githubUserToken.updateMany({
    where: { userId, encryptedRefreshToken: seen.encryptedRefreshToken },
    data: tokenColumns(tokens),
  });
  if (updated.count > 0) {
    return {
      accessToken: tokens.accessToken,
      login: seen.login,
      expiresAt: tokens.accessExpiresAt,
    };
  }

  const latest = await prisma.githubUserToken
    .findUnique({ where: { userId } })
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub token of ${userId}:`, err);
      return null;
    });
  return latest ? storedAccess(userId, latest) : null;
}

/** The columns a stored token pair writes, whichever path stores it. */
function tokenColumns(tokens: GithubUserTokens) {
  // Without `expires_in` GitHub means a token with no expiry; the far future is
  // what "never" looks like in this row, and no refresh is attempted for it.
  const accessExpiresAt = tokens.accessExpiresAt ?? new Date(Date.now() + 365 * 24 * 60 * 60_000);
  const refreshExpiresAt = tokens.refreshExpiresAt ?? accessExpiresAt;
  return {
    encryptedAccessToken: encrypt(tokens.accessToken),
    encryptedRefreshToken: encrypt(tokens.refreshToken ?? ""),
    accessExpiresAt,
    refreshExpiresAt,
    refreshError: null,
    refreshErrorAt: null,
  };
}

/** Store a fresh pair for a user, keeping the login it belongs to. */
async function storeUserTokens(
  userId: string,
  tokens: GithubUserTokens,
  knownLogin?: string,
): Promise<{ access: GithubUserAccess; login: string }> {
  const login = knownLogin ?? (await readUserLogin(tokens.accessToken));
  const columns = tokenColumns(tokens);

  await prisma.githubUserToken.upsert({
    where: { userId },
    create: { userId, ...columns, login },
    update: { ...columns, login },
  });

  return {
    access: { accessToken: tokens.accessToken, login, expiresAt: tokens.accessExpiresAt },
    login,
  };
}

// ─── Installations ──────────────────────────────────────────────────────────

/**
 * Bring the stored installations in line with what GitHub says this user reaches.
 *
 * Rows are upserted by GitHub's installation id, the access row is stamped, and
 * an installation the user can no longer reach loses its access row — the
 * installation itself stays, because another account may still use it.
 */
export async function syncGithubInstallations(
  userId: string,
  accessToken?: string,
): Promise<GithubInstallationView[]> {
  const access = accessToken
    ? { accessToken, login: "", expiresAt: null }
    : await readGithubUserAccess(userId);
  if (!access) return [];

  const summaries = await listInstallations(access.accessToken).catch((err: unknown) => {
    console.error(`Failed to list the GitHub installations of ${userId}:`, err);
    return null;
  });
  if (!summaries) return [];

  const seen: string[] = [];
  // A row another sync just created is newer than this pass and stays.
  const syncStarted = new Date();
  let repositoryReads = 0;
  for (const summary of summaries) {
    const repositories =
      summary.repositorySelection === "selected" && repositoryReads < MAX_REPOSITORY_SYNCS
        ? await listInstallationRepositories(access.accessToken, summary.installationId).catch(
            (err: unknown) => {
              console.error(
                `Failed to list the repositories of installation ${summary.installationId}:`,
                err,
              );
              return null;
            },
          )
        : null;
    if (repositories) repositoryReads += 1;

    const installation = await prisma.githubInstallation.upsert({
      where: { installationId: summary.installationId },
      create: {
        id: newId(),
        installationId: summary.installationId,
        accountLogin: summary.accountLogin,
        accountType: summary.accountType,
        repositorySelection: summary.repositorySelection,
        ...(repositories ? { repositories } : {}),
        ...(summary.permissions ? { permissions: summary.permissions } : {}),
        suspendedAt: summary.suspended ? new Date() : null,
      },
      update: {
        accountLogin: summary.accountLogin,
        accountType: summary.accountType,
        repositorySelection: summary.repositorySelection,
        ...(repositories ? { repositories } : {}),
        ...(summary.permissions ? { permissions: summary.permissions } : {}),
        suspendedAt: summary.suspended ? new Date() : null,
      },
    });

    await prisma.githubInstallationAccess.upsert({
      where: { userId_installationId: { userId, installationId: installation.id } },
      create: { userId, installationId: installation.id, lastSeenAt: new Date() },
      update: { lastSeenAt: new Date() },
    });
    seen.push(installation.id);
  }

  await prisma.githubInstallationAccess.deleteMany({
    where: {
      userId,
      installationId: { notIn: seen },
      lastSeenAt: { lt: syncStarted },
    },
  });

  return readGithubInstallations(userId);
}

/**
 * The installations, re-read from GitHub when the stored ones are a minute old.
 *
 * This is what makes an installation that happened outside Saale — the browser
 * tab where the app was installed on an organization — appear on its own.
 */
export async function refreshGithubInstallations(
  userId: string,
): Promise<GithubInstallationView[]> {
  const key = `github-install-sync:${userId}`;
  try {
    const claimed = await getRedis().set(key, "1", "EX", INSTALLATION_SYNC_TTL_SECONDS, "NX");
    if (claimed !== "OK") return readGithubInstallations(userId);
  } catch (err) {
    console.error(`Failed to claim the GitHub installation sync of ${userId}:`, err);
  }
  return syncGithubInstallations(userId);
}

/**
 * An installation row as it comes out of Postgres.
 *
 * `id` is Saale's own row id, which a mint takes instead of GitHub's guessable
 * installation number; `installationView` deliberately does not forward it.
 */
type GithubInstallationRow = {
  id: string;
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  repositories: unknown;
  suspendedAt: Date | null;
};

/** What one stored installation says, whether the card or a mint reads it. */
function installationView(row: GithubInstallationRow): GithubInstallationView {
  return {
    installationId: row.installationId,
    accountLogin: row.accountLogin,
    accountType: row.accountType,
    repositorySelection: row.repositorySelection,
    repositories: isStringArray(row.repositories) ? row.repositories : null,
    suspended: row.suspendedAt !== null,
  };
}

/** The installations this account may use, as the card lists them. */
export async function readGithubInstallations(userId: string): Promise<GithubInstallationView[]> {
  const rows = await prisma.githubInstallationAccess
    .findMany({ where: { userId }, include: { installation: true } })
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub installations of ${userId}:`, err);
      return [];
    });

  return rows
    .map((row) => installationView(row.installation))
    .sort((a, b) => a.accountLogin.localeCompare(b.accountLogin));
}

/**
 * The installation that owns a repository owner, if this account may use it.
 *
 * GitHub logins are case-insensitive, so the comparison is too. A suspended
 * installation is not usable and reads as absent.
 */
export async function githubInstallationForOwner(
  userId: string,
  owner: string,
): Promise<GithubInstallationTarget | null> {
  const wanted = owner.trim().toLowerCase();
  if (!wanted) return null;

  const access = await prisma.githubInstallationAccess
    .findFirst({
      where: {
        userId,
        installation: {
          accountLogin: { equals: wanted, mode: "insensitive" },
          suspendedAt: null,
        },
      },
      include: { installation: true },
    })
    .catch((err: unknown) => {
      console.error(`Failed to find the GitHub installation for ${wanted} of ${userId}:`, err);
      return null;
    });
  if (!access) return null;

  return { rowId: access.installation.id, ...installationView(access.installation) };
}

// ─── Which repositories an installation may use ─────────────────────────────

/** One installation's repository set, as the card shows it. */
export interface GithubInstallationRepositories {
  /** GitHub's installation id. */
  installationId: string;
  accountLogin: string;
  /** "User" | "Organization" — decides where GitHub's settings page lives. */
  accountType: string;
  /** "all" or "selected". */
  selection: string;
  /** Repositories the installation covers, which is the whole answer. */
  installed: { id: string; name: string; fullName: string }[];
}

/**
 * The access row for one installation of one account, or a refusal.
 *
 * The id is GitHub's — the number the card shows, the API paths take and the
 * picker sends back — not Saale's own row id. The access row is what says
 * whether this account may act on that installation at all.
 */
async function requireInstallationAccess(userId: string, installationId: string) {
  const row = await prisma.githubInstallationAccess.findFirst({
    where: { userId, installation: { installationId } },
    include: { installation: true },
  });
  if (!row) throw new GithubAppError("This account has no access to that GitHub installation.");
  if (row.installation.suspendedAt)
    throw new GithubAppError("That GitHub installation is suspended.");
  return row.installation;
}

/**
 * The app's permissions as GitHub has them now, written back when they moved.
 *
 * The stored copy is only as fresh as the last save in the admin panel, and a
 * permission added on GitHub is exactly the change that happens without Saale
 * knowing: the panel would keep reporting what the app was registered with, and
 * an admin who just granted the missing one would see the old verdict. One
 * `GET /app` when the panel opens is cheaper than being wrong, and a read GitHub
 * refuses leaves the stored set alone.
 *
 * `stored` is the row the caller already read. The comparison is entry by entry
 * rather than over serialised text: the column is `jsonb`, which hands its keys
 * back in its own order, so two equal sets would differ on every read and write
 * on every panel open.
 */
async function refreshGithubAppPermissions(
  stored: GithubAppSummary,
): Promise<Record<string, string> | null> {
  const credentials = await readGithubAppCredentials();
  if (!credentials) return stored.permissions;

  try {
    const jwt = await createAppJwt({
      appId: credentials.appId,
      privateKey: credentials.privateKey,
    });
    const identity = await readAppIdentity(jwt);
    const fresh = identity.permissions ?? null;
    // No set to store: an update with empty data would still bump `updatedAt`.
    if (!fresh) return null;
    if (!samePermissions(fresh, stored.permissions)) {
      await prisma.githubApp.update({
        where: { id: GITHUB_APP_ID },
        data: { permissions: fresh as Prisma.InputJsonValue },
      });
    }
    return fresh;
  } catch (err) {
    console.error("Failed to re-read the GitHub App's permissions:", err);
    return stored.permissions;
  }
}

/** Whether two permission sets say the same thing, in whatever order they arrive. */
function samePermissions(
  fresh: Record<string, string>,
  stored: Record<string, string> | null | undefined,
): boolean {
  if (!stored) return false;
  const names = Object.keys(fresh);
  return (
    names.length === Object.keys(stored).length &&
    names.every((name) => fresh[name] === stored[name])
  );
}

/**
 * What one installation covers.
 *
 * Read with the account's own token, so GitHub answers with what *this* person
 * may see. Saale shows the set and nothing else: changing it is GitHub's own
 * page, because GitHub only lets an app narrow or extend an installation from
 * there (the API's two installation calls refuse a repository the installation
 * does not already cover, and a personal installation cannot be extended over
 * the API at all).
 */
export async function readGithubInstallationRepositories(
  userId: string,
  installationId: string,
): Promise<GithubInstallationRepositories> {
  const installation = await requireInstallationAccess(userId, installationId);
  const access = await readGithubUserAccess(userId);
  if (!access) throw new GithubAppError("Connect GitHub again: the authorization has expired.");

  const installed = await listInstallationRepositoryRefs(
    access.accessToken,
    installation.installationId,
  );

  return {
    installationId: installation.installationId,
    accountLogin: installation.accountLogin,
    accountType: installation.accountType,
    selection: installation.repositorySelection,
    installed,
  };
}

// ─── Minting ────────────────────────────────────────────────────────────────

/**
 * An installation token, for the whole installation unless a scope narrows it.
 *
 * Only an account with an access row may mint: the check is here rather than in
 * the caller, because an installation id is a guessable number. The token is
 * cached in Redis until a minute before it expires, keyed by installation and by
 * the scope, so two chats that ask for the same one share it.
 */
export async function mintGithubInstallationToken(options: {
  userId: string;
  installationId: string;
  scope?: GithubTokenScope;
}): Promise<{ token: string; expiresAt: Date }> {
  const access = await prisma.githubInstallationAccess.findUnique({
    where: {
      userId_installationId: { userId: options.userId, installationId: options.installationId },
    },
    include: { installation: true },
  });
  if (!access) {
    throw new GithubAppError("This account has no access to that GitHub installation.");
  }
  if (access.installation.suspendedAt) {
    throw new GithubAppError("That GitHub installation is suspended.");
  }

  const key = tokenCacheKey(options.installationId, options.scope);
  const cached = await getRedis()
    .get(key)
    .catch((err: unknown) => {
      console.error("Failed to read a cached GitHub installation token:", err);
      return null;
    });
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as { token: string; expiresAt: string };
      return { token: parsed.token, expiresAt: new Date(parsed.expiresAt) };
    } catch (err) {
      console.error("Failed to read a cached GitHub installation token, minting a new one:", err);
    }
  }

  const app = await requireGithubApp();
  const jwt = await createAppJwt(app);
  const minted = await createInstallationToken({
    jwt,
    installationId: access.installation.installationId,
    ...(options.scope ? { scope: options.scope } : {}),
  });

  const ttlSeconds = Math.max(
    60,
    Math.round((minted.expiresAt.getTime() - Date.now() - TOKEN_CACHE_SKEW_MS) / 1000),
  );
  await getRedis()
    .set(
      key,
      JSON.stringify({ token: minted.token, expiresAt: minted.expiresAt.toISOString() }),
      "EX",
      ttlSeconds,
    )
    .catch((err: unknown) => {
      console.error("Failed to cache a GitHub installation token:", err);
    });

  return minted;
}

/** Everything the connection card needs, in one read. */
export async function readGithubAppStatus(userId: string): Promise<GithubAppStatus> {
  const app = await readGithubAppSummary();
  const token = await prisma.githubUserToken
    .findUnique({
      where: { userId },
      select: { login: true, accessExpiresAt: true, refreshError: true },
    })
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub token of ${userId}:`, err);
      return null;
    });

  return {
    configured: Boolean(app?.enabled),
    slug: app?.slug ?? null,
    name: app?.name ?? null,
    permissions: app?.permissions ?? null,
    authorized: token
      ? { login: token.login, expiresAt: token.accessExpiresAt, error: token.refreshError }
      : null,
    installations: token ? await readGithubInstallations(userId) : [],
  };
}

/**
 * Forget the sync mark, so the next status read asks GitHub again.
 *
 * GitHub's install flow returns the browser to the app's setup URL, and this is
 * what that redirect calls: the installation just happened, so a card that
 * waited out the minute would look broken for no reason.
 */
export async function forgetGithubInstallationSync(userId: string): Promise<void> {
  await getRedis()
    .del(`github-install-sync:${userId}`)
    .catch((err: unknown) => {
      console.error(`Failed to clear the GitHub installation sync mark of ${userId}:`, err);
    });
}

// ─── Redis keys and helpers ─────────────────────────────────────────────────

function loginKey(userId: string): string {
  return `github-app-login:${userId}`;
}

/**
 * One cache entry per installation and scope.
 *
 * The scope is hashed so the key stays short and no repository name sits in
 * Redis in the clear.
 */
function tokenCacheKey(installationId: string, scope: GithubTokenScope | undefined): string {
  const shape = scope
    ? createHash("sha256")
        .update(
          JSON.stringify({
            repositories: [...(scope.repositories ?? [])].sort(),
            permissions: Object.entries(scope.permissions ?? {}).sort(),
          }),
        )
        .digest("hex")
        .slice(0, 16)
    : "all";
  return `github-app-token:${installationId}:${shape}`;
}

async function readStoredLogin(userId: string): Promise<StoredLogin | null> {
  const raw = await getRedis()
    .get(loginKey(userId))
    .catch((err: unknown) => {
      console.error(`Failed to read the GitHub sign-in of ${userId}:`, err);
      return null;
    });
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as StoredLogin;
    return {
      ...parsed,
      expiresAt: new Date(parsed.expiresAt),
    };
  } catch (err) {
    console.error(`Failed to parse the GitHub sign-in of ${userId}:`, err);
    return null;
  }
}

async function writeStoredLogin(userId: string, login: StoredLogin): Promise<void> {
  await getRedis()
    .set(loginKey(userId), JSON.stringify(login), "EX", LOGIN_TTL_SECONDS)
    .catch((err: unknown) => {
      console.error(`Failed to store the GitHub sign-in of ${userId}:`, err);
    });
}

function toDeviceLogin(login: StoredLogin): GithubDeviceLogin {
  return {
    userCode: login.userCode,
    verificationUri: login.verificationUri,
    expiresAt: login.expiresAt,
  };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((entry) => typeof entry === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** Re-exported so callers do not import the client just for a type. */
export type { GithubInstallationSummary };
