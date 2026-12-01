// Set env before the crypto and public-url modules read it.
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BETTER_AUTH_URL = "https://saale.example";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { decrypt, encrypt } from "@/lib/crypto";
import { startFakeMcpServer, type FakeMcpServer } from "../../helpers/fake-mcp-server";
import { startFakeOAuthServer, type FakeOAuthServer } from "../../helpers/fake-oauth-server";

/** In-memory stand-ins for the two stores the OAuth flow writes to. */
const store = vi.hoisted(() => ({
  credentials: new Map<string, Record<string, unknown>>(),
  redis: new Map<string, string>(),
  expiry: new Map<string, number>(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    mcpOAuthCredential: {
      findUnique: vi.fn(
        async ({ where }: { where: { serverId: string } }) =>
          store.credentials.get(where.serverId) ?? null,
      ),
      findFirst: vi.fn(async ({ where }: { where: { serverId: string; userId: string } }) => {
        const row = store.credentials.get(where.serverId);
        return row && row.userId === where.userId ? row : null;
      }),
      findMany: vi.fn(
        async ({ where }: { where: { userId: string; serverId: { in: string[] } } }) =>
          [...store.credentials.values()]
            .filter(
              (row) =>
                row.userId === where.userId && where.serverId.in.includes(row.serverId as string),
            )
            .map((row) => ({ serverId: row.serverId })),
      ),
      deleteMany: vi.fn(async ({ where }: { where: { serverId: string; userId: string } }) => {
        let count = 0;
        const row = store.credentials.get(where.serverId);
        if (row && row.userId === where.userId) {
          store.credentials.delete(where.serverId);
          count = 1;
        }
        return { count };
      }),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { serverId: string };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const existing = store.credentials.get(where.serverId);
          const row = existing
            ? { ...existing, ...update }
            : { serverId: where.serverId, ...create };
          store.credentials.set(where.serverId, row);
          return row;
        },
      ),
    },
  },
}));

vi.mock("@/lib/branding/workspace", () => ({
  getWorkspaceName: async () => "Saale",
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    // `PX` and `NX` as the refresh lock uses them: a held key is not taken.
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      const expiresIn = args[0] === "PX" || args[0] === "EX" ? Number(args[1]) : undefined;
      const onlyIfAbsent = args.includes("NX");
      const deadline = store.expiry.get(key);
      const held = store.redis.has(key) && (deadline === undefined || deadline > Date.now());
      if (onlyIfAbsent && held) return null;
      store.redis.set(key, value);
      if (expiresIn !== undefined) store.expiry.set(key, Date.now() + expiresIn);
      else store.expiry.delete(key);
      return "OK";
    }),
    get: vi.fn(async (key: string) => {
      const deadline = store.expiry.get(key);
      if (deadline !== undefined && deadline <= Date.now()) {
        store.redis.delete(key);
        store.expiry.delete(key);
      }
      return store.redis.get(key) ?? null;
    }),
    del: vi.fn(async (...keys: string[]) =>
      keys.reduce((count, key) => count + (store.redis.delete(key) ? 1 : 0), 0),
    ),
    eval: vi.fn(async (_script: string, _keys: number, key: string, token: string) => {
      if (store.redis.get(key) !== token) return 0;
      store.redis.delete(key);
      return 1;
    }),
  }),
}));

import {
  clearMcpOAuthCredential,
  completeMcpOAuthSignIn,
  completeMcpOAuthSignInFromUrl,
  createMcpAuthProvider,
  hasMcpOAuthCredential,
  loadMcpOAuthCredentialIds,
  markMcpOAuthSignInSucceeded,
  mcpOAuthClientMetadata,
  mcpOAuthClientMetadataUrl,
  mcpOAuthRedirectUrl,
  readMcpOAuthFlow,
  resolveMcpOAuthState,
  startMcpOAuthSignIn,
} from "@/lib/mcp/oauth";
import { probeMcpServer } from "@/lib/mcp/probe";

const USER_ID = "user-1";
const SERVER_ID = "srv-1";

describe("MCP OAuth", () => {
  let as: FakeOAuthServer;
  let mcp: FakeMcpServer;

  beforeEach(async () => {
    store.credentials.clear();
    store.redis.clear();
    store.expiry.clear();

    as = await startFakeOAuthServer();
    mcp = await startFakeMcpServer({
      requireToken: as.accessToken,
      challenge: `Bearer resource_metadata="${as.url}/.well-known/oauth-protected-resource"`,
      tools: [{ name: "HassTurnOn", description: "Turn something on" }],
    });
    as.setResourceUrl(mcp.url);
  });

  afterEach(async () => {
    await mcp.close();
    await as.close();
  });

  function server() {
    return { id: SERVER_ID, userId: USER_ID, name: "fakehome", url: mcp.url };
  }

  /** Drive a full sign-in the way the settings page and browser do. */
  async function signIn(): Promise<void> {
    const target = server();

    // A connection with no credentials asks the server, learns where to sign
    // in, and reports that the user must.
    await probeMcpServer({
      url: target.url,
      authProvider: createMcpAuthProvider(target),
    }).catch((err) => {
      if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
    });

    const start = await startMcpOAuthSignIn(target);
    if (start.status !== "pending" || !start.authorizationUrl) {
      throw new Error("expected a browser sign-in");
    }

    const redirect = await fetch(start.authorizationUrl, { redirect: "manual" });
    const callback = new URL(redirect.headers.get("location") ?? "");
    await completeMcpOAuthSignIn(target, { code: callback.searchParams.get("code") ?? "" });
    await markMcpOAuthSignInSucceeded(USER_ID, SERVER_ID);
  }

  it("uses the public app URL as the redirect URI", () => {
    expect(mcpOAuthRedirectUrl()).toBe("https://saale.example/api/mcp/oauth/callback");
  });

  it("registers the host the sign-in was started from", async () => {
    const target = server();
    await expect(
      probeMcpServer({ url: target.url, authProvider: createMcpAuthProvider(target) }),
    ).rejects.toBeInstanceOf(McpOAuthAuthorizationRequiredError);

    const start = await startMcpOAuthSignIn(target, { baseUrl: "https://preview.example" });
    const authorizationUrl = new URL(start.authorizationUrl!);

    // A page served from a preview hostname is not on localhost, so the code
    // has to come back to the address the browser is actually on.
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
      "https://preview.example/api/mcp/oauth/callback",
    );
  });

  it("completes a sign-in and authenticates with the stored token", async () => {
    const target = server();

    // The connection test learns where the server wants the sign-in to happen.
    await expect(
      probeMcpServer({ url: target.url, authProvider: createMcpAuthProvider(target) }),
    ).rejects.toBeInstanceOf(McpOAuthAuthorizationRequiredError);

    const start = await startMcpOAuthSignIn(target);
    expect(start.status).toBe("pending");

    const authorizationUrl = new URL(start.authorizationUrl!);
    expect(authorizationUrl.origin).toBe(as.url);
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(mcpOAuthRedirectUrl());
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    // Dynamic client registration ran, against the public redirect URI.
    expect(as.registrationRequests).toHaveLength(1);

    const redirect = await fetch(start.authorizationUrl!, { redirect: "manual" });
    expect(redirect.status).toBe(302);
    const callback = new URL(redirect.headers.get("location")!);
    const state = callback.searchParams.get("state")!;

    // Saale's callback resolves the server from the state it stored.
    expect(await resolveMcpOAuthState(state)).toEqual({ userId: USER_ID, serverId: SERVER_ID });

    await completeMcpOAuthSignIn(target, { code: callback.searchParams.get("code")! });
    await markMcpOAuthSignInSucceeded(USER_ID, SERVER_ID);

    expect(await hasMcpOAuthCredential(USER_ID, SERVER_ID)).toBe(true);
    expect((await readMcpOAuthFlow(USER_ID, SERVER_ID))?.status).toBe("succeeded");

    const provider = createMcpAuthProvider(target);
    expect(await provider.token()).toBe(as.accessToken);

    const result = await probeMcpServer({ url: target.url, authProvider: provider });
    expect(result.tools.map((tool) => tool.name)).toEqual(["HassTurnOn"]);
  });

  it("identifies with this instance's document where the server reads one", async () => {
    const documented = await startFakeOAuthServer({ clientMetadataDocument: true });
    const documentedServer = await startFakeMcpServer({
      requireToken: documented.accessToken,
      challenge: `Bearer resource_metadata="${documented.url}/.well-known/oauth-protected-resource"`,
    });
    documented.setResourceUrl(documentedServer.url);
    const target = { id: "srv-2", userId: USER_ID, name: "documented", url: documentedServer.url };

    try {
      // The connection learns where the server wants the sign-in to happen.
      await probeMcpServer({
        url: target.url,
        authProvider: createMcpAuthProvider(target),
      }).catch((err) => {
        if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
      });

      const start = await startMcpOAuthSignIn(target);
      if (start.status !== "pending" || !start.authorizationUrl) {
        throw new Error("expected a browser sign-in");
      }
      const authorizationUrl = new URL(start.authorizationUrl);

      // The document's address is the client, so nothing is registered.
      expect(authorizationUrl.searchParams.get("client_id")).toBe(mcpOAuthClientMetadataUrl());
      expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(mcpOAuthRedirectUrl());
      expect(documented.registrationRequests).toHaveLength(0);

      const redirect = await fetch(start.authorizationUrl, { redirect: "manual" });
      const callback = new URL(redirect.headers.get("location")!);
      await completeMcpOAuthSignIn(target, {
        code: callback.searchParams.get("code")!,
        iss: callback.searchParams.get("iss")!,
      });

      expect(await createMcpAuthProvider(target).token()).toBe(documented.accessToken);
    } finally {
      await documentedServer.close();
      await documented.close();
    }
  });

  it("describes this instance in its client metadata document", async () => {
    const document = await mcpOAuthClientMetadata();

    expect(document.client_id).toBe(mcpOAuthClientMetadataUrl());
    expect(document.redirect_uris).toEqual([mcpOAuthRedirectUrl()]);
    expect(document.token_endpoint_auth_method).toBe("none");
  });

  it("falls back to a loopback sign-in the user finishes by pasting", async () => {
    const native = await startFakeOAuthServer({ loopbackOnly: true });
    const nativeServer = await startFakeMcpServer({
      requireToken: native.accessToken,
      challenge: `Bearer resource_metadata="${native.url}/.well-known/oauth-protected-resource"`,
    });
    native.setResourceUrl(nativeServer.url);
    const target = { id: "srv-3", userId: USER_ID, name: "native", url: nativeServer.url };

    try {
      await probeMcpServer({
        url: target.url,
        authProvider: createMcpAuthProvider(target),
      }).catch((err) => {
        if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
      });

      const start = await startMcpOAuthSignIn(target);
      expect(start.status).toBe("pending");
      expect(start.manual).toBe(true);

      const authorizationUrl = new URL(start.authorizationUrl!);
      expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
        "http://127.0.0.1:33418/callback",
      );
      // The public callback was refused first, so both attempts are on record.
      expect(native.registrationRequests).toHaveLength(2);

      // The browser follows the redirect and cannot load the page; its address
      // is all the user has to hand back.
      const redirect = await fetch(start.authorizationUrl!, { redirect: "manual" });
      const pasted = redirect.headers.get("location")!;
      await completeMcpOAuthSignInFromUrl(target, pasted);

      expect(await createMcpAuthProvider(target).token()).toBe(native.accessToken);
    } finally {
      await nativeServer.close();
      await native.close();
    }
  });

  it("falls back when the consent page refuses the client", async () => {
    const broken = await startFakeOAuthServer({
      clientMetadataDocument: true,
      // A server that advertises documents and then answers `invalid_client`.
      refuseAuthorize: true,
      loopbackOnly: true,
    });
    const brokenServer = await startFakeMcpServer({
      requireToken: broken.accessToken,
      challenge: `Bearer resource_metadata="${broken.url}/.well-known/oauth-protected-resource"`,
    });
    broken.setResourceUrl(brokenServer.url);
    const target = { id: "srv-4", userId: USER_ID, name: "documented", url: brokenServer.url };

    try {
      await probeMcpServer({
        url: target.url,
        authProvider: createMcpAuthProvider(target),
      }).catch((err) => {
        if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
      });

      const start = await startMcpOAuthSignIn(target);

      expect(start.manual).toBe(true);
      expect(new URL(start.authorizationUrl!).searchParams.get("client_id")).not.toBe(
        mcpOAuthClientMetadataUrl(),
      );
    } finally {
      await brokenServer.close();
      await broken.close();
    }
  });

  it("refuses a pasted address that belongs to no sign-in", async () => {
    await expect(
      completeMcpOAuthSignInFromUrl(server(), "http://127.0.0.1:33418/callback?code=x&state=y"),
    ).rejects.toThrow(/no sign-in is waiting/i);
  });

  it("reports needs-auth before any sign-in is stored", async () => {
    await expect(
      probeMcpServer({ url: mcp.url, authProvider: createMcpAuthProvider(server()) }),
    ).rejects.toBeInstanceOf(McpOAuthAuthorizationRequiredError);
    expect(await hasMcpOAuthCredential(USER_ID, SERVER_ID)).toBe(false);
  });

  it("refreshes the access token on a 401 without a new sign-in", async () => {
    await signIn();
    const before = as.tokenRequests.length;

    const provider = createMcpAuthProvider(server());
    const onUnauthorized = provider.onUnauthorized;
    if (!onUnauthorized) throw new Error("the OAuth provider must handle 401s");
    await onUnauthorized({
      response: new Response(null, { status: 401 }),
      serverUrl: new URL(mcp.url),
      fetch: globalThis.fetch,
      token: as.accessToken,
    });

    expect(as.tokenRequests.slice(before).map((request) => request.grant_type)).toContain(
      "refresh_token",
    );
    expect(await provider.token()).toBe(as.accessToken);
  });

  it("asks for offline_access so the server issues a refresh token", async () => {
    const offline = await startFakeOAuthServer({ offlineAccess: true });
    const offlineServer = await startFakeMcpServer({
      requireToken: offline.accessToken,
      challenge: `Bearer resource_metadata="${offline.url}/.well-known/oauth-protected-resource"`,
    });
    offline.setResourceUrl(offlineServer.url);
    const target = { id: "srv-5", userId: USER_ID, name: "offline", url: offlineServer.url };

    try {
      await probeMcpServer({ url: target.url, authProvider: createMcpAuthProvider(target) }).catch(
        (err) => {
          if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
        },
      );

      const start = await startMcpOAuthSignIn(target);
      const authorizationUrl = new URL(start.authorizationUrl!);

      expect(authorizationUrl.searchParams.get("scope")).toBe("mcp:tools offline_access");
      // OIDC servers ask for consent before granting a refresh token.
      expect(authorizationUrl.searchParams.get("prompt")).toBe("consent");
    } finally {
      await offlineServer.close();
      await offline.close();
    }
  });

  it("keeps a rotating refresh token working across refreshes", async () => {
    const rotating = await startFakeOAuthServer({ rotateRefreshTokens: true });
    const rotatingServer = await startFakeMcpServer({
      acceptToken: () => rotating.currentAccessToken(),
      challenge: `Bearer resource_metadata="${rotating.url}/.well-known/oauth-protected-resource"`,
    });
    rotating.setResourceUrl(rotatingServer.url);
    const target = { id: "srv-6", userId: USER_ID, name: "rotating", url: rotatingServer.url };

    try {
      await probeMcpServer({ url: target.url, authProvider: createMcpAuthProvider(target) }).catch(
        (err) => {
          if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
        },
      );
      const start = await startMcpOAuthSignIn(target);
      const redirect = await fetch(start.authorizationUrl!, { redirect: "manual" });
      const callback = new URL(redirect.headers.get("location")!);
      await completeMcpOAuthSignIn(target, { code: callback.searchParams.get("code")! });

      // Each round is one expired access token and one refresh, and every
      // refresh token is spent exactly once.
      for (let round = 1; round <= 3; round++) {
        rotating.expireAccessToken();
        const result = await probeMcpServer({
          url: target.url,
          authProvider: createMcpAuthProvider(target),
        });
        expect(result.tools.map((tool) => tool.name)).toEqual(["HassTurnOn"]);
        expect(rotating.revoked).toBe(false);
      }

      const refreshes = rotating.tokenRequests.filter(
        (request) => request.grant_type === "refresh_token",
      );
      expect(refreshes).toHaveLength(3);
      expect(new Set(refreshes.map((request) => request.refresh_token)).size).toBe(3);
    } finally {
      await rotatingServer.close();
      await rotating.close();
    }
  });

  it("uses the token another process refreshed instead of refreshing again", async () => {
    await signIn();
    const before = as.tokenRequests.length;

    // Another instance holds the refresh lock while it refreshes this grant.
    const lockKey = `mcp-oauth-refresh:${SERVER_ID}`;
    store.redis.set(lockKey, "other-process");
    store.expiry.set(lockKey, Date.now() + 5_000);

    const provider = createMcpAuthProvider(server());
    const onUnauthorized = provider.onUnauthorized;
    if (!onUnauthorized) throw new Error("the OAuth provider must handle 401s");

    const refreshing = onUnauthorized({
      response: new Response(null, { status: 401 }),
      serverUrl: new URL(mcp.url),
      fetch: globalThis.fetch,
      token: as.accessToken,
    });

    // It is waiting for the lock. Then the holder stores its tokens and lets go.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const row = store.credentials.get(SERVER_ID)!;
    const state = JSON.parse(decrypt(row.encryptedState as string)) as {
      tokens?: Record<string, unknown>;
    };
    state.tokens = { ...state.tokens, access_token: "token-from-the-other-process" };
    row.encryptedState = encrypt(JSON.stringify(state));
    store.redis.delete(lockKey);
    store.expiry.delete(lockKey);

    await refreshing;

    // The grant was spent once: nothing refreshed here, the holder's token is used.
    expect(as.tokenRequests.slice(before)).toHaveLength(0);
    expect(await provider.token()).toBe("token-from-the-other-process");
  });

  it("refreshes once when two sessions ask at the same time", async () => {
    const rotating = await startFakeOAuthServer({ rotateRefreshTokens: true });
    const rotatingServer = await startFakeMcpServer({
      acceptToken: () => rotating.currentAccessToken(),
      challenge: `Bearer resource_metadata="${rotating.url}/.well-known/oauth-protected-resource"`,
    });
    rotating.setResourceUrl(rotatingServer.url);
    const target = { id: "srv-7", userId: USER_ID, name: "rotating", url: rotatingServer.url };

    try {
      await probeMcpServer({ url: target.url, authProvider: createMcpAuthProvider(target) }).catch(
        (err) => {
          if (!(err instanceof McpOAuthAuthorizationRequiredError)) throw err;
        },
      );
      const start = await startMcpOAuthSignIn(target);
      const redirect = await fetch(start.authorizationUrl!, { redirect: "manual" });
      const callback = new URL(redirect.headers.get("location")!);
      await completeMcpOAuthSignIn(target, { code: callback.searchParams.get("code")! });

      rotating.expireAccessToken();
      const stale = rotating.accessToken;
      const before = rotating.tokenRequests.length;

      const providers = [createMcpAuthProvider(target), createMcpAuthProvider(target)];
      await Promise.all(
        providers.map((provider) =>
          provider.onUnauthorized!({
            response: new Response(null, { status: 401 }),
            serverUrl: new URL(target.url),
            fetch: globalThis.fetch,
            token: stale,
          }),
        ),
      );

      // One refresh token, one grant: the second session waited for the first
      // instead of spending the same token again, which would kill the grant.
      const refreshes = rotating.tokenRequests
        .slice(before)
        .filter((request) => request.grant_type === "refresh_token");
      expect(refreshes).toHaveLength(1);
      expect(rotating.revoked).toBe(false);
      expect(await providers[0]!.token()).toBe(rotating.currentAccessToken());
      expect(await providers[1]!.token()).toBe(rotating.currentAccessToken());
    } finally {
      await rotatingServer.close();
      await rotating.close();
    }
  });

  it("scopes credentials to their owner and clears them on sign out", async () => {
    await signIn();
    store.credentials.set("srv-2", {
      serverId: "srv-2",
      userId: "someone-else",
      serverUrl: "https://other.example/mcp",
      encryptedState: "irrelevant",
    });

    expect(await loadMcpOAuthCredentialIds(USER_ID, [SERVER_ID, "srv-2"])).toEqual(
      new Set([SERVER_ID]),
    );
    expect(await hasMcpOAuthCredential("someone-else", SERVER_ID)).toBe(false);

    await clearMcpOAuthCredential(USER_ID, SERVER_ID);
    expect(await hasMcpOAuthCredential(USER_ID, SERVER_ID)).toBe(false);
  });
});
