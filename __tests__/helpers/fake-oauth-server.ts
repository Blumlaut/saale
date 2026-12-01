/**
 * A minimal OAuth 2.1 authorization server for tests.
 *
 * Serves the discovery documents, dynamic client registration, the
 * authorization endpoint (which redirects straight back with a code) and the
 * token endpoint, so an MCP sign-in can be driven end to end without a browser.
 */

import http from "node:http";

export interface FakeOAuthServer {
  url: string;
  /** The access token every grant issues. */
  accessToken: string;
  /** The refresh token the code exchange returns. */
  refreshToken: string;
  /** The access token the latest grant issued, for a server that accepts only it. */
  currentAccessToken(): string | null;
  /** Authorization requests the server received, in order. */
  authorizationRequests: URL[];
  /** Token requests, as parsed form bodies. */
  tokenRequests: Record<string, string>[];
  /** Client metadata registrations the server received. */
  registrationRequests: Record<string, unknown>[];
  /** Whether a refresh token came back after it was spent, which revoked the grant. */
  revoked: boolean;
  /** Stop accepting the current access token, as an expired one would be rejected. */
  expireAccessToken(): void;
  /** The protected resource the metadata advertises; set once the MCP server exists. */
  setResourceUrl(url: string): void;
  close(): Promise<void>;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Whether a redirect URI points at the machine the browser runs on. */
function isLoopback(uri: string): boolean {
  try {
    const url = new URL(uri);
    return url.hostname === "127.0.0.1" || url.hostname === "localhost";
  } catch {
    return false;
  }
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

export async function startFakeOAuthServer(
  options: {
    accessToken?: string;
    clientMetadataDocument?: boolean;
    /** Register only loopback redirect URIs, as servers that only admit native apps do. */
    loopbackOnly?: boolean;
    /** Answer the authorization request with `invalid_client`, as a broken document server does. */
    refuseAuthorize?: boolean;
    /** Advertise the OpenID Connect `offline_access` scope, as servers that issue refresh tokens do. */
    offlineAccess?: boolean;
    /** Rotate the refresh token on every use, and revoke the grant when an old one comes back. */
    rotateRefreshTokens?: boolean;
  } = {},
): Promise<FakeOAuthServer> {
  const accessToken = options.accessToken ?? "access-token-1";
  const refreshToken = "refresh-token-1";

  let resourceUrl = "";
  let codeCounter = 0;
  let grantCounter = 0;
  let revoked = false;
  /** The access token the server still accepts; a refresh issues the next one. */
  let acceptedAccessToken: string | null = accessToken;
  /** The refresh token the grant currently answers to. */
  let currentRefreshToken = refreshToken;
  const issuedCodes = new Set<string>();
  const authorizationRequests: URL[] = [];
  const tokenRequests: Record<string, string>[] = [];
  const registrationRequests: Record<string, unknown>[] = [];

  /** The tokens of the next grant: rotated with `rotateRefreshTokens`, fixed otherwise. */
  function issueTokens(): { access_token: string; refresh_token: string } {
    if (!options.rotateRefreshTokens) {
      acceptedAccessToken = accessToken;
      return { access_token: accessToken, refresh_token: refreshToken };
    }
    grantCounter += 1;
    acceptedAccessToken = `access-token-${grantCounter}`;
    currentRefreshToken = `refresh-token-${grantCounter}`;
    return { access_token: acceptedAccessToken, refresh_token: currentRefreshToken };
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const requestUrl = new URL(req.url ?? "/", origin);

      switch (requestUrl.pathname) {
        case "/.well-known/oauth-protected-resource":
          json(res, 200, {
            resource: resourceUrl,
            authorization_servers: [origin],
            scopes_supported: ["mcp:tools"],
          });
          return;

        case "/.well-known/oauth-authorization-server":
          json(res, 200, {
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            registration_endpoint: `${origin}/register`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            ...(options.offlineAccess ? { scopes_supported: ["mcp:tools", "offline_access"] } : {}),
            ...(options.clientMetadataDocument
              ? {
                  client_id_metadata_document_supported: true,
                  authorization_response_iss_parameter_supported: true,
                }
              : {}),
          });
          return;

        case "/register": {
          const registration = JSON.parse((await readBody(req)) || "{}") as {
            redirect_uris?: string[];
          };
          registrationRequests.push(registration as Record<string, unknown>);
          const redirects = registration.redirect_uris ?? [];
          if (options.loopbackOnly && redirects.some((uri) => !isLoopback(uri))) {
            json(res, 400, { error: "invalid_redirect_uri" });
            return;
          }
          json(res, 200, {
            client_id: "saale-test-client",
            redirect_uris: redirects,
            token_endpoint_auth_method: "none",
          });
          return;
        }

        case "/authorize": {
          if (options.refuseAuthorize) {
            authorizationRequests.push(requestUrl);
            json(res, 400, { error: "invalid_client" });
            return;
          }
          authorizationRequests.push(requestUrl);
          const code = `code-${++codeCounter}`;
          issuedCodes.add(code);

          const redirect = new URL(requestUrl.searchParams.get("redirect_uri") ?? origin);
          redirect.searchParams.set("code", code);
          const state = requestUrl.searchParams.get("state");
          if (state) redirect.searchParams.set("state", state);
          // RFC 9207: a server that promises the `iss` parameter sends it.
          if (options.clientMetadataDocument) redirect.searchParams.set("iss", origin);

          res.writeHead(302, { location: redirect.href });
          res.end();
          return;
        }

        case "/token": {
          const params = new URLSearchParams(await readBody(req));
          const body = Object.fromEntries(params) as Record<string, string>;
          tokenRequests.push(body);

          if (body.grant_type === "authorization_code" && !issuedCodes.has(body.code ?? "")) {
            json(res, 400, { error: "invalid_grant" });
            return;
          }
          issuedCodes.delete(body.code ?? "");

          // A rotated-away refresh token is a dead grant: the server revokes the
          // family, which is what forces a sign-in in the real world.
          if (body.grant_type === "refresh_token" && body.refresh_token !== currentRefreshToken) {
            revoked = true;
            json(res, 400, { error: "invalid_grant" });
            return;
          }

          json(res, 200, {
            ...issueTokens(),
            token_type: "Bearer",
            expires_in: 3_600,
          });
          return;
        }

        default:
          res.writeHead(404);
          res.end();
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake OAuth server has no port");

  return {
    url: `http://127.0.0.1:${address.port}`,
    accessToken,
    refreshToken,
    currentAccessToken: () => acceptedAccessToken,
    authorizationRequests,
    tokenRequests,
    registrationRequests,
    get revoked() {
      return revoked;
    },
    expireAccessToken: () => {
      acceptedAccessToken = null;
    },
    setResourceUrl: (url) => {
      resourceUrl = url;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
