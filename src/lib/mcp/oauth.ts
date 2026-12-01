/**
 * OAuth 2.1 for a user's MCP servers.
 *
 * A remote MCP server that answers 401 with a bearer challenge wants an OAuth
 * sign-in. The agent session cannot start a browser, so the split is:
 *
 * - **Credentials** live in `McpOAuthCredential`, one encrypted blob per server
 *   (Pi's `McpOAuthState`: client registration, tokens, PKCE state, discovery).
 *   Pi's own store is a host-wide `mcp-auth.json`, which belongs to the machine's
 *   Pi install and every tenant at once, so Saale supplies its own store instead.
 * - **The session** authenticates through Pi's `AuthProvider`, which sends the
 *   stored token and refreshes it on a 401. Refresh tokens rotate, so the store
 *   hands out a Redis lock and one process refreshes at a time; a refresh never
 *   registers a client or prepares a browser step, which would spend the grant
 *   on a sign-in nobody opens. When the grant is gone (no refresh token, or a
 *   rotated-away one) the provider throws `McpOAuthAuthorizationRequiredError`,
 *   which the MCP extension reports as `needs-auth`.
 * - **The sign-in** runs here, driven by the settings page: Pi performs discovery
 *   and dynamic client registration, and the browser is sent to the authorization
 *   endpoint. The provider redirects back to *Saale's public URL*
 *   (`<public url>/api/mcp/oauth/callback`), not a loopback port, because the
 *   user's browser cannot reach the server host's loopback interface.
 *
 * `authorizeMcp` and `McpOAuthProvider` are Pi's, so anything Pi learns about
 * OAuth (a new registration method, a discovery fix) applies here unchanged.
 */

import { randomUUID } from "node:crypto";
import { McpAuthRequiredError, type AuthProvider, type McpFetch } from "@earendil-works/pi-mcp";
import {
  authorizeMcp,
  discoverOAuthServerInfo,
  McpOAuthAuthorizationRequiredError,
  McpOAuthProvider,
  McpRefreshLockBusyError,
  parseWwwAuthenticate,
  responseFromRedirectUrl,
  type AuthorizationServerMetadata,
  type McpOAuthServerStore,
  type McpOAuthState,
  type OAuthChallenge,
  type OAuthDiscoveryState,
} from "@earendil-works/pi-mcp/oauth";
import { OAuthError, OAuthRegistrationError } from "@earendil-works/pi-mcp/oauth";
import { registrationErrorCode } from "./oauth-errors";
import { getWorkspaceName } from "@/lib/branding/workspace";
import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { getPublicUrl } from "@/lib/public-url";
import { getRedis } from "@/lib/redis";

/** How long a sign-in may wait for the user before its browser state is dropped. */
const FLOW_TTL_SECONDS = 15 * 60;

/** How long a server's last OAuth challenge is kept, to guide the next sign-in. */
const CHALLENGE_TTL_SECONDS = 60 * 60;

/** Access tokens this close to expiry are refreshed before they are sent. */
const REFRESH_SKEW_MS = 30_000;

/**
 * How long a refresh lock lives. Every authorization-server request is bounded
 * well below it, so a refresh finishes before its lock expires; a killed holder
 * leaves the lock behind for one TTL at most.
 */
const LOCK_TTL_MS = 45_000;

/**
 * How long to wait for another process's refresh. It is waited for twice: to
 * take the lock, and, when the holder kept it, for the token it stores.
 */
const LOCK_WAIT_MS = 15_000;
const LOCK_RETRY_MS = 100;

/** Bound on one authorization-server request, so a refresh cannot outlive its lock. */
const OAUTH_REQUEST_TIMEOUT_MS = 15_000;

/** The database fields OAuth needs of a server. */
export interface McpOAuthServer {
  id: string;
  userId: string;
  name: string;
  url: string;
}

/** What a server's last 401 asked for, reused when the user signs in. */
export interface McpOAuthChallengeInfo {
  resourceMetadataUrl: string | null;
  scope: string | null;
}

/** The browser-facing state of a server's sign-in. */
export interface McpOAuthFlow {
  status: "pending" | "succeeded" | "failed";
  error: string | null;
  authorizationUrl: string | null;
  /** The browser cannot deliver the answer, so the user pastes the address it ends on. */
  manual: boolean;
}

/** The stored flow, which also carries what the callback needs to finish. */
interface StoredMcpOAuthFlow extends McpOAuthFlow {
  userId: string;
  serverId: string;
  scope: string | null;
  resourceMetadataUrl: string | null;
  /** Where the authorization request asked the browser to come back. */
  redirectUrl: string;
  /** The `redirect_uri` the authorization request carried, which the exchange must repeat. */
  requestRedirectUrl?: string;
  /** The `state` the authorization response must carry. */
  state: string;
  updatedAt: string;
}

/**
 * The redirect URI for a server that will not call back to a public address:
 * a loopback one, which the browser cannot reach. The user finishes the
 * sign-in by pasting the address the browser ends on, the same way a terminal
 * client does. Nothing listens on the port, so it only has to stay the same
 * between the two halves of one sign-in.
 */
const LOOPBACK_REDIRECT_URL = "http://127.0.0.1:33418/callback";

/** How long the check of a consent page may take. */
const CONSENT_PROBE_TIMEOUT_MS = 10_000;

/** Where a sign-in registered to send the browser, and whether it can answer. */
interface SignInAttempt {
  redirectUrl: string;
  manual: boolean;
  /** This instance's address for this sign-in, which names its client document. */
  baseUrl: string;
}

/**
 * Redirect URI an authorization server sends the browser back to.
 *
 * `baseUrl` is the address the request reached this instance at, when the
 * configured public URL is a loopback one (see `getRequestPublicUrl`).
 */
export function mcpOAuthRedirectUrl(baseUrl: string = getPublicUrl()): string {
  return `${baseUrl}/api/mcp/oauth/callback`;
}

/**
 * Where this instance's client metadata document is served. A server that reads
 * Client ID Metadata Documents takes this URL as the client id, so it can check
 * who is signing in without a registration step.
 */
export function mcpOAuthClientMetadataUrl(baseUrl: string = getPublicUrl()): string {
  return `${baseUrl}/api/mcp/oauth/client-metadata`;
}

/** The document itself: what this client is called, and where it comes back to. */
export async function mcpOAuthClientMetadata(
  baseUrl: string = getPublicUrl(),
): Promise<Record<string, unknown>> {
  return {
    client_id: mcpOAuthClientMetadataUrl(baseUrl),
    client_name: await getWorkspaceName(),
    client_uri: baseUrl,
    redirect_uris: [mcpOAuthRedirectUrl(baseUrl)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/**
 * Whether a sign-in may identify as this instance's document. The document is
 * one for every server, which is safe only where the server returns the `iss`
 * parameter it promised (RFC 9207). Without that, a code meant for another
 * server could arrive here.
 */
function acceptsClientMetadataDocument(metadata: AuthorizationServerMetadata | undefined): boolean {
  return Boolean(
    metadata?.client_id_metadata_document_supported &&
    metadata.authorization_response_iss_parameter_supported &&
    metadata.token_endpoint_auth_methods_supported?.includes("none"),
  );
}

/** The document to identify with, or undefined to register instead. */
function clientMetadataDocumentFor(
  metadata: AuthorizationServerMetadata | undefined,
  baseUrl: string,
) {
  const url = mcpOAuthClientMetadataUrl(baseUrl);
  // A document is read over https; a dev server's http address cannot serve one.
  if (!url.startsWith("https:") || !acceptsClientMetadataDocument(metadata)) return undefined;
  return { url, redirectUrl: mcpOAuthRedirectUrl(baseUrl) };
}

/**
 * Pi's OAuth state for one server, encrypted at rest.
 *
 * Pi calls `save` for every change (discovery, PKCE verifier, tokens), so the
 * write path is a plain upsert; Pi serialises its own updates per provider.
 * `withRefreshLock` is what keeps two processes from refreshing the same grant
 * at once, which is how a rotating refresh token gets lost.
 */
function createOAuthStateStore(server: McpOAuthServer): McpOAuthServerStore {
  return {
    async load() {
      const row = await prisma.mcpOAuthCredential.findUnique({
        where: { serverId: server.id },
      });
      if (!row || row.userId !== server.userId) return undefined;
      try {
        return JSON.parse(decrypt(row.encryptedState)) as McpOAuthState;
      } catch (err) {
        console.error(
          `Failed to read the stored OAuth state for MCP server "${server.name}":`,
          err,
        );
        return undefined;
      }
    },
    async save(state) {
      const encryptedState = encrypt(JSON.stringify(state));
      await prisma.mcpOAuthCredential.upsert({
        where: { serverId: server.id },
        create: {
          serverId: server.id,
          userId: server.userId,
          serverUrl: server.url,
          encryptedState,
        },
        update: { userId: server.userId, serverUrl: server.url, encryptedState },
      });
    },
    withRefreshLock: (fn) => withRefreshLock(server.id, fn),
  };
}

/**
 * Pi's OAuth client for one server, against the redirect URI this sign-in
 * registered.
 *
 * The client name is what the server's consent page shows, so it carries the
 * instance's own name. A loopback sign-in registers like a native app, which is
 * why it identifies with a document only where the redirect is our own address.
 */
async function createOAuthClientProvider(
  server: McpOAuthServer,
  onRedirect: (url: URL) => void,
  attempt: SignInAttempt,
): Promise<McpOAuthProvider> {
  return new McpOAuthProvider({
    serverUrl: server.url,
    redirectUrl: attempt.redirectUrl,
    clientMetadata: { client_name: await getWorkspaceName() },
    // Servers that read a metadata document take this instance's own address as
    // the client, which needs no registration and no loopback callback.
    ...(attempt.manual
      ? {}
      : {
          clientMetadataDocument: (metadata) =>
            clientMetadataDocumentFor(metadata, attempt.baseUrl),
        }),
    store: createOAuthStateStore(server),
    onRedirect,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Refreshes already running in this process, by server.
 *
 * Redis is the lock across instances. When it cannot be reached, this one still
 * keeps one process from refreshing the same grant twice, which is the case a
 * single Saale instance hits most.
 */
const localRefreshes = new Map<string, Promise<unknown>>();

function withLocalLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
  const previous = localRefreshes.get(serverId) ?? Promise.resolve();
  const run = previous.then(fn);
  const queued = run.catch(() => undefined);
  localRefreshes.set(serverId, queued);
  return run.finally(() => {
    // A later waiter replaces the entry; the last one takes it out.
    if (localRefreshes.get(serverId) === queued) localRefreshes.delete(serverId);
  });
}

/**
 * Run `fn` while no other process refreshes this server's tokens.
 *
 * Refresh tokens rotate: two refreshes that both send the old token lose the
 * grant, and the server answers the loser with `invalid_grant`, after which the
 * stored tokens are gone and only a new sign-in restores them. So a caller that
 * cannot take the lock within the wait throws `McpRefreshLockBusyError` and
 * leaves the refresh to the holder instead of racing it.
 */
async function withRefreshLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
  const key = `mcp-oauth-refresh:${serverId}`;
  const token = randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;
  let redis: ReturnType<typeof getRedis>;
  let held = false;

  try {
    redis = getRedis();
    while (Date.now() < deadline) {
      if ((await redis.set(key, token, "PX", LOCK_TTL_MS, "NX")) === "OK") {
        held = true;
        break;
      }
      await delay(LOCK_RETRY_MS);
    }
  } catch (err) {
    console.error(`Failed to take the MCP OAuth refresh lock for server ${serverId}:`, err);
    return withLocalLock(serverId, fn);
  }

  if (!held) throw new McpRefreshLockBusyError();

  try {
    return await fn();
  } finally {
    await redis
      .eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        key,
        token,
      )
      .catch((err) =>
        console.error(`Failed to release the MCP OAuth refresh lock for server ${serverId}:`, err),
      );
  }
}

function challengeKey(serverId: string): string {
  return `mcp-oauth-challenge:${serverId}`;
}

function flowKey(serverId: string): string {
  return `mcp-oauth-flow:${serverId}`;
}

function stateKey(state: string): string {
  return `mcp-oauth-state:${state}`;
}

/** Remember what a server's 401 asked for, so the next sign-in can reuse it. */
export async function rememberMcpOAuthChallenge(
  serverId: string,
  challenge: McpOAuthChallengeInfo,
): Promise<void> {
  await getRedis().set(
    challengeKey(serverId),
    JSON.stringify(challenge),
    "EX",
    CHALLENGE_TTL_SECONDS,
  );
}

async function readMcpOAuthChallenge(serverId: string): Promise<McpOAuthChallengeInfo | null> {
  try {
    const raw = await getRedis().get(challengeKey(serverId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as McpOAuthChallengeInfo;
    return {
      resourceMetadataUrl: parsed.resourceMetadataUrl ?? null,
      scope: parsed.scope ?? null,
    };
  } catch (err) {
    console.error(`Failed to read the OAuth challenge for MCP server ${serverId}:`, err);
    return null;
  }
}

/**
 * Remember the OAuth challenge an MCP client error carries.
 *
 * A server that reports its sign-in requirements in `WWW-Authenticate` may name
 * a resource metadata URL the default discovery would miss, so the challenge is
 * kept for the next sign-in.
 */
export async function cacheMcpOAuthChallenge(serverId: string, err: unknown): Promise<void> {
  if (!(err instanceof McpAuthRequiredError) || !err.wwwAuthenticate) return;
  if (!/resource_metadata=/i.test(err.wwwAuthenticate)) return;

  const challenge = parseWwwAuthenticate(err.wwwAuthenticate);
  if (!challenge.resourceMetadataUrl && !challenge.scope) return;

  await rememberMcpOAuthChallenge(serverId, {
    resourceMetadataUrl: challenge.resourceMetadataUrl?.href ?? null,
    scope: challenge.scope ?? null,
  });
}

/**
 * `fetch` with a deadline per request.
 *
 * A refresh holds the store's lock until its token request comes back, so an
 * authorization server that never answers would let the lock expire and a
 * second process refresh with the token this one is still spending.
 */
function boundedFetch(fetch: McpFetch = globalThis.fetch): McpFetch {
  return (input, init) => {
    const timeout = AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return fetch(input, { ...init, signal });
  };
}

/**
 * Wait for the refresh another process is running to store its token.
 *
 * Returns whether the stored access token left `staleToken`, which it does as
 * soon as the holder saves. The grant is untouched either way: reporting a
 * sign-in is cheaper than racing the holder for the same refresh token.
 */
async function waitForNewToken(
  store: McpOAuthServerStore,
  staleToken: string | undefined,
): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    await delay(LOCK_RETRY_MS);
    if ((await store.load())?.tokens?.access_token !== staleToken) return true;
  }
  return false;
}

/**
 * The bearer token to send, refreshed when it is about to expire and the
 * server gave us a refresh token. Report an interactive sign-in as
 * `McpOAuthAuthorizationRequiredError`, which the MCP extension turns into
 * `needs-auth` rather than a failed server.
 */
export function createMcpAuthProvider(server: McpOAuthServer): AuthProvider {
  const store = createOAuthStateStore(server);
  let refreshing: Promise<void> | undefined;

  const refresh = (
    staleToken: string | undefined,
    fetch?: McpFetch,
    challenge?: OAuthChallenge,
  ): Promise<void> => {
    refreshing ??= (async () => {
      try {
        await store.withRefreshLock(async () => {
          const state = await store.load();

          // Another process (or a fresh sign-in) already replaced the token.
          if (state?.tokens?.access_token !== staleToken) return;
          if (!state?.tokens?.refresh_token) throw new McpOAuthAuthorizationRequiredError();

          const cached = challenge?.resourceMetadataUrl
            ? undefined
            : await readMcpOAuthChallenge(server.id);
          const resourceMetadataUrl =
            challenge?.resourceMetadataUrl ??
            (cached?.resourceMetadataUrl ? new URL(cached.resourceMetadataUrl) : undefined);

          const provider = await createOAuthClientProvider(
            server,
            () => {},
            attemptFromFlow(await readStoredFlow(server.id)),
          );
          // Refresh only: a failure here means a sign-in, never a new
          // registration or an authorization request nobody will open
          // (which would also replace a sign-in the user has pending).
          const result = await authorizeMcp(provider, {
            serverUrl: server.url,
            refreshOnly: true,
            ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
            ...(challenge?.scope ? { scope: challenge.scope } : {}),
            fetch: boundedFetch(fetch),
          });
          if (result === "REDIRECT") throw new McpOAuthAuthorizationRequiredError();
        });
      } catch (err) {
        if (!(err instanceof McpRefreshLockBusyError)) throw err;
        // Someone else is refreshing this grant. Its tokens land in the store
        // when it is done, so there is nothing to do but wait for them.
        if (await waitForNewToken(store, staleToken)) return;
        console.error(
          `Gave up waiting for another MCP OAuth refresh of "${server.name}" to store its token`,
        );
        throw new McpOAuthAuthorizationRequiredError();
      }
    })().finally(() => {
      refreshing = undefined;
    });

    return refreshing;
  };

  return {
    async token() {
      // A refresh already running may be about to store the token we want.
      await refreshing?.catch(() => {});

      const state = await store.load();
      const token = state?.tokens?.access_token;
      const expired =
        state?.tokensExpireAt !== undefined && state.tokensExpireAt - REFRESH_SKEW_MS <= Date.now();
      if (!expired || !state?.tokens?.refresh_token) return token;

      // A failed refresh falls through: the request goes out with the old token
      // and its 401 decides whether a sign-in is required.
      await refresh(token).catch((err) => {
        console.error(`Failed to refresh the MCP OAuth token for "${server.name}":`, err);
      });
      return (await store.load())?.tokens?.access_token;
    },

    async onUnauthorized(context) {
      const challenge = parseWwwAuthenticate(context.response.headers.get("www-authenticate"));

      if (challenge.resourceMetadataUrl || challenge.scope) {
        await rememberMcpOAuthChallenge(server.id, {
          resourceMetadataUrl: challenge.resourceMetadataUrl?.href ?? null,
          scope: challenge.scope ?? null,
        }).catch((err) => {
          console.error(`Failed to store the OAuth challenge for "${server.name}":`, err);
        });
      }

      // A refresh keeps the granted scope, so a server asking for more needs a
      // new sign-in rather than a silent retry.
      if (challenge.error === "insufficient_scope") {
        throw new McpOAuthAuthorizationRequiredError();
      }

      await refresh(context.token, context.fetch, challenge);
    },
  };
}

/** Whether a server has stored OAuth credentials, for the settings list. */
export async function loadMcpOAuthCredentialIds(
  userId: string,
  serverIds: string[],
): Promise<Set<string>> {
  if (serverIds.length === 0) return new Set();
  const rows = await prisma.mcpOAuthCredential.findMany({
    where: { userId, serverId: { in: serverIds } },
    select: { serverId: true },
  });
  return new Set(rows.map((row) => row.serverId));
}

/** Whether one server has stored OAuth credentials. */
export async function hasMcpOAuthCredential(userId: string, serverId: string): Promise<boolean> {
  const row = await prisma.mcpOAuthCredential.findFirst({
    where: { serverId, userId },
    select: { serverId: true },
  });
  return row !== null;
}

/** Drop a server's OAuth credentials (sign out, or a replaced endpoint). */
export async function clearMcpOAuthCredential(userId: string, serverId: string): Promise<void> {
  await prisma.mcpOAuthCredential.deleteMany({ where: { serverId, userId } });
}

function toPublicFlow(flow: StoredMcpOAuthFlow): McpOAuthFlow {
  return {
    status: flow.status,
    error: flow.error,
    authorizationUrl: flow.authorizationUrl,
    manual: flow.manual,
  };
}

async function writeFlow(flow: StoredMcpOAuthFlow): Promise<void> {
  try {
    await getRedis().set(flowKey(flow.serverId), JSON.stringify(flow), "EX", FLOW_TTL_SECONDS);
  } catch (err) {
    console.error(`Failed to store the MCP OAuth flow for server ${flow.serverId}:`, err);
  }
}

/** The state of a server's sign-in, readable only by its owner. */
export async function readMcpOAuthFlow(
  userId: string,
  serverId: string,
): Promise<McpOAuthFlow | null> {
  const stored = await readStoredFlow(serverId);
  if (!stored || stored.userId !== userId) return null;
  return toPublicFlow(stored);
}

async function readStoredFlow(serverId: string): Promise<StoredMcpOAuthFlow | null> {
  try {
    const raw = await getRedis().get(flowKey(serverId));
    if (!raw) return null;
    return JSON.parse(raw) as StoredMcpOAuthFlow;
  } catch (err) {
    console.error(`Failed to read the MCP OAuth flow for server ${serverId}:`, err);
    return null;
  }
}

/** Forget a server's sign-in (started over, signed out, or completed). */
export async function clearMcpOAuthFlow(serverId: string): Promise<void> {
  await getRedis()
    .del(flowKey(serverId))
    .catch((err) => console.error(`Failed to clear the MCP OAuth flow for ${serverId}:`, err));
}

/** Map the `state` in a callback to the server that is signing in. */
export async function resolveMcpOAuthState(
  state: string,
): Promise<{ userId: string; serverId: string } | null> {
  try {
    const raw = await getRedis().get(stateKey(state));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId: string; serverId: string };
    if (!parsed.userId || !parsed.serverId) return null;
    return parsed;
  } catch (err) {
    console.error("Failed to resolve an MCP OAuth callback state:", err);
    return null;
  }
}

/** Drop the one-time `state` a callback was resolved with. */
export async function clearMcpOAuthState(state: string): Promise<void> {
  await getRedis()
    .del(stateKey(state))
    .catch((err) => console.error("Failed to clear an MCP OAuth callback state:", err));
}

export interface McpOAuthStartResult {
  /** `succeeded` when the stored refresh token was still good and no browser is needed. */
  status: "pending" | "succeeded";
  authorizationUrl: string | null;
  /** The browser cannot deliver the answer, so the user pastes the address it ends on. */
  manual: boolean;
}

/** Codes that mean this server will not have this client, or its address. */
const REFUSED_CLIENT_CODES = ["invalid_redirect_uri", "invalid_client_metadata", "invalid_client"];

/** Whether a failed start means the server refused our address rather than failing. */
function refusesClient(err: unknown): boolean {
  if (err instanceof OAuthRegistrationError) {
    const code = registrationErrorCode(err.body);
    return code !== null && REFUSED_CLIENT_CODES.includes(code);
  }
  if (err instanceof OAuthError) return REFUSED_CLIENT_CODES.includes(err.code);
  return false;
}

/**
 * Whether the consent page itself refuses this client. A server can advertise
 * client metadata documents and then answer the authorization request with
 * `invalid_client`, which leaves no callback to wait for.
 */
async function refusesAuthorizationUrl(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(CONSENT_PROBE_TIMEOUT_MS),
    });
    if (response.status < 400) return false;
    const parsed = JSON.parse(await response.text()) as { error?: unknown };
    return typeof parsed.error === "string" && REFUSED_CLIENT_CODES.includes(parsed.error);
  } catch (err) {
    // An answer we cannot read says nothing about the client; the browser decides.
    console.error("Failed to read the MCP authorization page:", err);
    return false;
  }
}

interface StartedSignIn {
  result: McpOAuthStartResult;
  /** The one-time `state`, kept so an abandoned attempt can be dropped. */
  state: string;
}

/**
 * What a sign-in should ask for, from the server's own answer.
 *
 * `offline_access` is added when the authorization server offers it: an OpenID
 * Connect server issues no refresh token without it, so the grant would expire
 * with the access token and the next chat would need a browser. Pi adds the
 * `prompt=consent` the scope requires.
 */
function scopeForSignIn(
  challenged: string | null,
  discovered: OAuthDiscoveryState | undefined,
): string | null {
  const advertised = discovered?.authorizationServerMetadata?.scopes_supported;
  const base = challenged ?? discovered?.resourceMetadata?.scopes_supported?.join(" ") ?? null;
  if (!base || !advertised?.includes("offline_access")) return base;

  const scopes = base.split(/\s+/).filter(Boolean);
  if (!scopes.includes("offline_access")) scopes.push("offline_access");
  return scopes.join(" ");
}

/**
 * The discovery a sign-in starts from: the stored one, or a fresh one saved for
 * the flow to reuse. Best effort, since the flow discovers for itself too.
 */
async function discoveryForSignIn(
  provider: McpOAuthProvider,
  server: McpOAuthServer,
  challenge: McpOAuthChallengeInfo | null,
): Promise<OAuthDiscoveryState | undefined> {
  const cached = await provider.discoveryState();
  if (cached?.authorizationServerUrl) return cached;

  try {
    const discovered = await discoverOAuthServerInfo(server.url, {
      ...(challenge?.resourceMetadataUrl
        ? { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }
        : {}),
      fetch: boundedFetch(),
      signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
    });
    const state: OAuthDiscoveryState = {
      ...discovered,
      ...(challenge?.resourceMetadataUrl
        ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
        : {}),
    };
    await provider.saveDiscoveryState(state);
    return state;
  } catch (err) {
    console.error(`Failed to discover the OAuth server of MCP server "${server.name}":`, err);
    return undefined;
  }
}

/** Ask the server for a sign-in URL over one redirect URI. */
async function startAttempt(
  server: McpOAuthServer,
  attempt: SignInAttempt,
  challenge: McpOAuthChallengeInfo | null,
): Promise<StartedSignIn> {
  let authorizationUrl: string | null = null;
  const provider = await createOAuthClientProvider(
    server,
    (url) => {
      authorizationUrl = url.href;
    },
    attempt,
  );
  const scope = scopeForSignIn(
    challenge?.scope ?? null,
    await discoveryForSignIn(provider, server, challenge),
  );

  // A `state` is one-shot, so a sign-in never reuses the last one (RFC 6749
  // 10.12). Pi keeps it in the store to survive a restart; dropping it here is
  // what makes the next one fresh.
  const store = createOAuthStateStore(server);
  const stored = await store.load();
  if (stored?.oauthState) {
    const next = { ...stored };
    delete next.oauthState;
    await store.save(next);
  }

  // Persist the CSRF state before the browser leaves, so the sign-in can be
  // finished in another request or after a reload.
  const state = await provider.state();
  await getRedis().set(
    stateKey(state),
    JSON.stringify({ userId: server.userId, serverId: server.id }),
    "EX",
    FLOW_TTL_SECONDS,
  );

  try {
    const result = await authorizeMcp(provider, {
      serverUrl: server.url,
      ...(challenge?.resourceMetadataUrl
        ? { resourceMetadataUrl: new URL(challenge.resourceMetadataUrl) }
        : {}),
      ...(scope ? { scope } : {}),
      fetch: boundedFetch(),
    });

    // The URI the authorization request carried, which the exchange repeats.
    const requestRedirectUrl =
      (authorizationUrl ? new URL(authorizationUrl).searchParams.get("redirect_uri") : null) ??
      attempt.redirectUrl;

    if (result === "AUTHORIZED") {
      await writeFlow({
        userId: server.userId,
        serverId: server.id,
        status: "succeeded",
        error: null,
        authorizationUrl: null,
        manual: attempt.manual,
        redirectUrl: attempt.redirectUrl,
        requestRedirectUrl,
        state,
        scope,
        resourceMetadataUrl: challenge?.resourceMetadataUrl ?? null,
        updatedAt: new Date().toISOString(),
      });
      return {
        result: { status: "succeeded", authorizationUrl: null, manual: attempt.manual },
        state,
      };
    }

    if (!authorizationUrl) {
      throw new Error("The authorization server did not return a sign-in URL");
    }

    await writeFlow({
      userId: server.userId,
      serverId: server.id,
      status: "pending",
      error: null,
      authorizationUrl,
      manual: attempt.manual,
      redirectUrl: attempt.redirectUrl,
      requestRedirectUrl,
      state,
      scope,
      resourceMetadataUrl: challenge?.resourceMetadataUrl ?? null,
      updatedAt: new Date().toISOString(),
    });
    return {
      result: { status: "pending", authorizationUrl, manual: attempt.manual },
      state,
    };
  } catch (err) {
    await clearMcpOAuthState(state);
    throw err;
  }
}

/** The redirect URI and answer path of a stored sign-in, or the public one. */
function attemptFromFlow(
  flow: StoredMcpOAuthFlow | null,
  baseUrl: string = getPublicUrl(),
): SignInAttempt {
  if (!flow) return { redirectUrl: mcpOAuthRedirectUrl(baseUrl), manual: false, baseUrl };
  return { redirectUrl: flow.redirectUrl, manual: flow.manual, baseUrl };
}

/**
 * Begin a sign-in: discover the authorization server, register a client when
 * needed, and produce the URL the user's browser must open.
 *
 * The public callback is tried first. A server that refuses it, or refuses the
 * client behind it, gets a loopback redirect instead, which the browser cannot
 * reach: the user pastes the address it ends on and Saale finishes there.
 *
 * A server whose grant is still refreshable is completed here instead, the same
 * rule Pi's CLI applies to `/mcp` sign-in.
 */
export async function startMcpOAuthSignIn(
  server: McpOAuthServer,
  options: { baseUrl?: string } = {},
): Promise<McpOAuthStartResult> {
  const baseUrl = options.baseUrl ?? getPublicUrl();
  const challenge = await readMcpOAuthChallenge(server.id);

  const publicAttempt = await startAttempt(
    server,
    { redirectUrl: mcpOAuthRedirectUrl(baseUrl), manual: false, baseUrl },
    challenge,
  ).catch((err) => {
    if (!refusesClient(err)) throw err;
    console.error(`MCP server "${server.name}" refused the public callback:`, err);
    return null;
  });

  if (publicAttempt) {
    if (publicAttempt.result.status === "succeeded") return publicAttempt.result;
    const authorizationUrl = publicAttempt.result.authorizationUrl;
    if (authorizationUrl && !(await refusesAuthorizationUrl(authorizationUrl))) {
      return publicAttempt.result;
    }
    await clearMcpOAuthState(publicAttempt.state);
  }

  const loopback = await startAttempt(
    server,
    { redirectUrl: LOOPBACK_REDIRECT_URL, manual: true, baseUrl },
    challenge,
  );
  return loopback.result;
}

/**
 * Finish a sign-in with the code the browser carried back. Pi exchanges it for
 * tokens (PKCE) against the discovery state the start step persisted.
 */
export async function completeMcpOAuthSignIn(
  server: McpOAuthServer,
  params: { code: string; iss?: string },
  options: { baseUrl?: string } = {},
): Promise<void> {
  const started = await readStoredFlow(server.id);
  const attempt = attemptFromFlow(started, options.baseUrl ?? getPublicUrl());
  const provider = await createOAuthClientProvider(server, () => {}, attempt);
  const result = await authorizeMcp(provider, {
    serverUrl: server.url,
    authorizationCode: params.code,
    // The exchange must use the URI the authorization request used.
    authorizationRedirectUrl: started?.requestRedirectUrl ?? attempt.redirectUrl,
    ...(params.iss ? { iss: params.iss } : {}),
    ...(started?.scope ? { scope: started.scope } : {}),
    ...(started?.resourceMetadataUrl
      ? { resourceMetadataUrl: new URL(started.resourceMetadataUrl) }
      : {}),
  });

  if (result !== "AUTHORIZED") {
    throw new Error("The authorization server did not issue a token");
  }
}

/**
 * Finish a sign-in the browser could not deliver: the user pasted the address
 * it ended on. The code is exchanged against the URI the request used.
 */
export async function completeMcpOAuthSignInFromUrl(
  server: McpOAuthServer,
  pasted: string,
  options: { baseUrl?: string } = {},
): Promise<void> {
  const started = await readStoredFlow(server.id);
  if (!started || started.status !== "pending" || !started.manual) {
    throw new Error("No sign-in is waiting for a pasted address. Start the sign-in again.");
  }

  const response = responseFromRedirectUrl(pasted.trim(), {
    state: started.state,
    redirectUrl: started.redirectUrl,
  });
  await completeMcpOAuthSignIn(
    server,
    {
      code: response.code,
      ...(response.iss ? { iss: response.iss } : {}),
    },
    options,
  );
}

/** Record that a sign-in completed, for the polling settings page. */
export async function markMcpOAuthSignInSucceeded(userId: string, serverId: string): Promise<void> {
  const started = await readStoredFlow(serverId);
  const flow: StoredMcpOAuthFlow = {
    userId,
    serverId,
    status: "succeeded",
    error: null,
    authorizationUrl: null,
    manual: started?.manual ?? false,
    redirectUrl: started?.redirectUrl ?? mcpOAuthRedirectUrl(),
    state: started?.state ?? "",
    scope: started?.scope ?? null,
    resourceMetadataUrl: started?.resourceMetadataUrl ?? null,
    updatedAt: new Date().toISOString(),
  };
  await writeFlow(flow);
}

/** Mark a sign-in failed, so a polling settings page learns why. */
export async function failMcpOAuthSignIn(
  userId: string,
  serverId: string,
  error: string,
): Promise<void> {
  const existing = await readStoredFlow(serverId);
  const flow: StoredMcpOAuthFlow = {
    userId,
    serverId,
    status: "failed",
    error,
    authorizationUrl: null,
    manual: existing?.manual ?? false,
    redirectUrl: existing?.redirectUrl ?? mcpOAuthRedirectUrl(),
    state: existing?.state ?? "",
    scope: existing?.scope ?? null,
    resourceMetadataUrl: existing?.resourceMetadataUrl ?? null,
    updatedAt: new Date().toISOString(),
  };
  await writeFlow(flow);
}
