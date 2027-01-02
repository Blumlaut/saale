process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Fakes: prisma, redis, crypto, and GitHub's answers ─────────────────────

const { db } = vi.hoisted(() => ({
  db: {
    githubApp: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    githubInstallation: { upsert: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    githubInstallationAccess: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    githubUserToken: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { redis, redisStore } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    redisStore: store,
    redis: {
      get: async (key: string) => store.get(key) ?? null,
      set: async (key: string, value: string, ...args: unknown[]) => {
        if (args.includes("NX") && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      del: async (key: string) => (store.delete(key) ? 1 : 0),
      eval: async () => 1,
    },
  };
});

vi.mock("@/lib/redis", () => ({ getRedis: () => redis }));

// A reversible stand-in, so a test can see that what is stored is not plaintext.
vi.mock("@/lib/crypto", () => ({
  encrypt: (value: string) => `enc:${value}`,
  decrypt: (value: string) => value.replace(/^enc:/, ""),
}));

const client = vi.hoisted(() => ({
  createAppJwt: vi.fn(async () => "jwt-1"),
  readAppIdentity: vi.fn(),
  requestDeviceCode: vi.fn(),
  pollDeviceCode: vi.fn(),
  refreshUserTokens: vi.fn(),
  readUserLogin: vi.fn(),
  listInstallations: vi.fn(),
  listInstallationRepositories: vi.fn(),
  listInstallationRepositoryRefs: vi.fn(),
  createInstallationToken: vi.fn(),
}));

vi.mock("@/lib/github/app-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/github/app-client")>();
  return { ...actual, ...client };
});

import { GithubApiError } from "@/lib/github/app-client";
import {
  GithubAppError,
  deleteGithubApp,
  readGithubAppSummary,
  readGithubAppSummaryFresh,
  readGithubInstallationRepositories,
  githubInstallationForOwner,
  mintGithubInstallationToken,
  pollGithubAppLogin,
  readGithubAppStatus,
  readGithubUserAccess,
  refreshGithubInstallations,
  saveGithubApp,
  signOutGithubApp,
  startGithubAppLogin,
  syncGithubInstallations,
} from "@/lib/github/app";

// ─── Fixtures ───────────────────────────────────────────────────────────────

const USER = "user-1";
const PEM = "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----";
const NOW = new Date("2026-05-01T12:00:00Z");

const APP_ROW = {
  id: "global",
  appId: "4711",
  clientId: "client-abc",
  encryptedClientSecret: "enc:secret",
  encryptedPrivateKey: `enc:${PEM}`,
  slug: "saale",
  name: "Saale",
  ownerLogin: "askguenther",
  permissions: { contents: "write" },
  enabled: true,
  updatedByUserId: "admin-1",
  createdAt: NOW,
  updatedAt: NOW,
};

/** An installation row as the client reports it. */
const INSTALLATION = {
  installationId: "1234",
  accountLogin: "acme",
  accountType: "Organization",
  repositorySelection: "selected",
  permissions: { contents: "write" },
  suspended: false,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  redisStore.clear();
  for (const model of Object.values(db)) {
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  for (const fn of Object.values(client)) (fn as ReturnType<typeof vi.fn>).mockReset();

  db.githubApp.findUnique.mockResolvedValue(APP_ROW);
  db.githubApp.upsert.mockImplementation(async ({ create }: { create: object }) => ({
    ...APP_ROW,
    ...create,
  }));
  db.githubInstallationAccess.deleteMany.mockResolvedValue({ count: 0 });
  db.githubInstallationAccess.findMany.mockResolvedValue([]);
  db.githubUserToken.deleteMany.mockResolvedValue({ count: 0 });
  db.githubUserToken.updateMany.mockResolvedValue({ count: 1 });
  client.createAppJwt.mockResolvedValue("jwt-1");
  // The picker re-reads the app's permissions; an app of this age holds neither
  // of the installation ones unless a test says otherwise.
  client.readAppIdentity.mockResolvedValue({
    slug: "saale",
    name: "Saale",
    ownerLogin: "askguenther",
    permissions: { contents: "write" },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ─── Saving the app ─────────────────────────────────────────────────────────

describe("saveGithubApp", () => {
  const save = (overrides: Partial<Parameters<typeof saveGithubApp>[0]> = {}) =>
    saveGithubApp({
      appId: "4711",
      clientId: "client-abc",
      clientSecret: "secret",
      privateKey: PEM,
      adminUserId: "admin-1",
      ...overrides,
    });

  it("refuses input that cannot be an app before it calls GitHub", async () => {
    await expect(save({ appId: "saale" })).rejects.toThrow(/app id is a number/);
    await expect(save({ clientSecret: "  " })).rejects.toThrow(/client secret/);
    await expect(save({ privateKey: "not a key" })).rejects.toThrow(/PEM/);

    expect(client.readAppIdentity).not.toHaveBeenCalled();
    expect(db.githubApp.upsert).not.toHaveBeenCalled();
  });

  it("verifies the credentials with GitHub and stores them encrypted", async () => {
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
      permissions: { contents: "write" },
    });

    const summary = await save();

    expect(client.createAppJwt).toHaveBeenCalledWith({ appId: "4711", privateKey: PEM });
    expect(client.readAppIdentity).toHaveBeenCalledWith("jwt-1");
    expect(db.githubApp.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          appId: "4711",
          encryptedClientSecret: "enc:secret",
          encryptedPrivateKey: `enc:${PEM}`,
          slug: "saale",
          enabled: true,
          updatedByUserId: "admin-1",
        }),
      }),
    );
    expect(summary).toMatchObject({ slug: "saale", ownerLogin: "askguenther", enabled: true });
    // Verifying is also where the form learns what the app was registered without.
    expect(summary.missingPermissions.map((entry) => entry.name)).toEqual([
      "pull_requests",
      "issues",
      "workflows",
      "actions",
      "checks",
      "metadata",
    ]);
    // Nothing secret comes back out.
    expect(JSON.stringify(summary)).not.toContain("secret");
  });

  it("answers with the set the row holds when GitHub sends none", async () => {
    // The upsert leaves the column alone in that case, so answering "no
    // permissions" would make the panel disagree with what it just wrote — and
    // offer to save credentials that are already missing a permission.
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
    });

    const summary = await save();

    const payload = db.githubApp.upsert.mock.calls[0]?.[0] as { update: Record<string, unknown> };
    expect("permissions" in payload.update).toBe(false);
    expect(summary.permissions).toEqual({ contents: "write" });
    expect(summary.missingPermissions.map((entry) => entry.name)).toEqual([
      "pull_requests",
      "issues",
      "workflows",
      "actions",
      "checks",
      "metadata",
    ]);
  });

  it("ignores a stored set that is not a map of levels", async () => {
    // The column is `jsonb`, so a shape GitHub never sends still has to be read.
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
    });
    db.githubApp.upsert.mockResolvedValue({ ...APP_ROW, permissions: ["contents"] });

    const summary = await save();

    expect(summary.permissions).toBeNull();
    expect(summary.missingPermissions.map((entry) => entry.name)).toEqual([
      "contents",
      "pull_requests",
      "issues",
      "workflows",
      "actions",
      "checks",
      "metadata",
    ]);
  });

  it("reports GitHub's refusal instead of storing unusable credentials", async () => {
    client.readAppIdentity.mockRejectedValue(
      new GithubApiError("A JSON web token could not be decoded", 401),
    );

    await expect(save()).rejects.toThrow(GithubAppError);
    await expect(save()).rejects.toThrow(/app id and the private key/);
    expect(db.githubApp.upsert).not.toHaveBeenCalled();
  });

  it("says the key is unreadable when the key is the problem, not GitHub", async () => {
    client.createAppJwt.mockRejectedValue(
      new GithubApiError("The GitHub App private key cannot be read", 0),
    );

    await expect(save()).rejects.toThrow(/private key could not be read/);
    expect(client.readAppIdentity).not.toHaveBeenCalled();
    expect(db.githubApp.upsert).not.toHaveBeenCalled();
  });
});

// ─── The sign-in ────────────────────────────────────────────────────────────

describe("startGithubAppLogin", () => {
  it("needs a configured app", async () => {
    db.githubApp.findUnique.mockResolvedValue(null);
    await expect(startGithubAppLogin(USER)).rejects.toThrow(/no GitHub App/);
  });

  it("stores the code in redis and hands it to the card", async () => {
    client.requestDeviceCode.mockResolvedValue({
      deviceCode: "device-123",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      expiresInSeconds: 900,
      intervalSeconds: 5,
    });

    const login = await startGithubAppLogin(USER);

    expect(login.userCode).toBe("WDJB-MJHT");
    expect(redisStore.get(`github-app-login:${USER}`)).toContain("device-123");
  });
});

describe("pollGithubAppLogin", () => {
  const startFlow = () => startGithubAppLogin(USER).catch(() => undefined);

  beforeEach(() => {
    client.requestDeviceCode.mockResolvedValue({
      deviceCode: "device-123",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      expiresInSeconds: 900,
      intervalSeconds: 5,
    });
  });

  it("is idle when nothing is in flight", async () => {
    expect(await pollGithubAppLogin(USER)).toEqual({ state: "idle" });
    expect(client.pollDeviceCode).not.toHaveBeenCalled();
  });

  it("waits out the interval before asking GitHub", async () => {
    await startFlow();
    await pollGithubAppLogin(USER);
    expect(client.pollDeviceCode).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(NOW.getTime() + 6_000));
    client.pollDeviceCode.mockResolvedValue({ state: "pending" });
    await pollGithubAppLogin(USER);
    expect(client.pollDeviceCode).toHaveBeenCalledWith("client-abc", "device-123");
  });

  it("adds GitHub's five seconds on a slow_down", async () => {
    await startFlow();
    vi.setSystemTime(new Date(NOW.getTime() + 6_000));
    client.pollDeviceCode.mockResolvedValue({ state: "slow-down" });

    const answer = await pollGithubAppLogin(USER);
    expect(answer.state).toBe("slow-down");

    // The next poll is ten seconds out, not five.
    client.pollDeviceCode.mockClear();
    vi.setSystemTime(new Date(NOW.getTime() + 12_000));
    await pollGithubAppLogin(USER);
    expect(client.pollDeviceCode).not.toHaveBeenCalled();
  });

  it("stores the token, forgets the code and syncs the installations", async () => {
    await startFlow();
    vi.setSystemTime(new Date(NOW.getTime() + 6_000));
    client.pollDeviceCode.mockResolvedValue({
      state: "authorized",
      tokens: {
        accessToken: "ghu_access",
        refreshToken: "ghr_refresh",
        accessExpiresAt: new Date(NOW.getTime() + 8 * 60 * 60_000),
        refreshExpiresAt: new Date(NOW.getTime() + 180 * 24 * 60 * 60_000),
      },
    });
    client.readUserLogin.mockResolvedValue("octocat");
    client.listInstallations.mockResolvedValue([]);

    const answer = await pollGithubAppLogin(USER);

    expect(answer).toEqual({ state: "authorized", login: "octocat" });
    expect(db.githubUserToken.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: USER,
          encryptedAccessToken: "enc:ghu_access",
          encryptedRefreshToken: "enc:ghr_refresh",
          login: "octocat",
        }),
      }),
    );
    expect(client.listInstallations).toHaveBeenCalledWith("ghu_access");
    expect(redisStore.has(`github-app-login:${USER}`)).toBe(false);
  });

  it("clears a code GitHub says has expired", async () => {
    await startFlow();
    vi.setSystemTime(new Date(NOW.getTime() + 6_000));
    client.pollDeviceCode.mockResolvedValue({ state: "expired" });

    expect(await pollGithubAppLogin(USER)).toEqual({ state: "expired" });
    expect(redisStore.has(`github-app-login:${USER}`)).toBe(false);
  });
});

// ─── The user's token ───────────────────────────────────────────────────────

describe("readGithubUserAccess", () => {
  const row = (expiresInMs: number) => ({
    userId: USER,
    encryptedAccessToken: "enc:ghu_access",
    encryptedRefreshToken: "enc:ghr_refresh",
    accessExpiresAt: new Date(Date.now() + expiresInMs),
    refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    login: "octocat",
    refreshError: null,
    refreshErrorAt: null,
  });

  it("returns the stored token while it is fresh", async () => {
    db.githubUserToken.findUnique.mockResolvedValue(row(4 * 60 * 60_000));

    expect(await readGithubUserAccess(USER)).toEqual({
      accessToken: "ghu_access",
      login: "octocat",
      expiresAt: expect.any(Date),
    });
    expect(client.refreshUserTokens).not.toHaveBeenCalled();
  });

  it("refreshes before the token runs out and keeps the pair", async () => {
    db.githubUserToken.findUnique.mockResolvedValue(row(60_000));
    client.refreshUserTokens.mockResolvedValue({
      accessToken: "ghu_new",
      refreshToken: "ghr_new",
      accessExpiresAt: new Date(Date.now() + 8 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60_000),
    });

    const access = await readGithubUserAccess(USER);

    expect(client.refreshUserTokens).toHaveBeenCalledWith({
      clientId: "client-abc",
      clientSecret: "secret",
      refreshToken: "ghr_refresh",
    });
    expect(access?.accessToken).toBe("ghu_new");
    expect(db.githubUserToken.updateMany).toHaveBeenCalledWith({
      where: { userId: USER, encryptedRefreshToken: "enc:ghr_refresh" },
      data: expect.objectContaining({
        encryptedAccessToken: "enc:ghu_new",
        encryptedRefreshToken: "enc:ghr_new",
      }),
    });
  });

  it("spends one refresh when two callers ask at once", async () => {
    db.githubUserToken.findUnique.mockResolvedValue(row(60_000));
    let land: (tokens: {
      accessToken: string;
      refreshToken: string;
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
    }) => void = () => {};
    client.refreshUserTokens.mockImplementation(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );

    const first = readGithubUserAccess(USER);
    const second = readGithubUserAccess(USER);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.refreshUserTokens).toHaveBeenCalledTimes(1);

    land({
      accessToken: "ghu_new",
      refreshToken: "ghr_new",
      accessExpiresAt: new Date(Date.now() + 8 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60_000),
    });

    const answers = await Promise.all([first, second]);
    // Both callers get the rotated token, and GitHub saw the refresh token once.
    expect(answers.map((answer) => answer?.accessToken)).toEqual(["ghu_new", "ghu_new"]);
    expect(client.refreshUserTokens).toHaveBeenCalledTimes(1);
  });

  it("keeps the linked account and records why GitHub refused a refresh", async () => {
    db.githubUserToken.findUnique.mockResolvedValue(row(60_000));
    client.refreshUserTokens.mockRejectedValue(new GithubApiError("Bad credentials", 401));

    expect(await readGithubUserAccess(USER)).toBeNull();
    // The row stays: the card shows the linked account and the reason it needs
    // reconnecting instead of silently losing who was linked.
    expect(db.githubUserToken.deleteMany).not.toHaveBeenCalled();
    expect(db.githubUserToken.updateMany).toHaveBeenCalledWith({
      where: { userId: USER, encryptedRefreshToken: "enc:ghr_refresh" },
      data: {
        refreshError: "GitHub refused to renew this connection: Bad credentials",
        refreshErrorAt: expect.any(Date),
      },
    });
  });

  it("keeps the linked account when the refresh token itself expired", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      ...row(60_000),
      refreshExpiresAt: new Date(Date.now() - 1_000),
    });

    expect(await readGithubUserAccess(USER)).toBeNull();
    expect(client.refreshUserTokens).not.toHaveBeenCalled();
    expect(db.githubUserToken.deleteMany).not.toHaveBeenCalled();
    expect(db.githubUserToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          refreshError: "GitHub's authorization has expired. Connect GitHub again.",
        }),
      }),
    );
  });

  it("does not re-ask GitHub on every read after a refusal", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      ...row(60_000),
      refreshError: "GitHub refused to renew this connection: Bad credentials",
      refreshErrorAt: new Date(Date.now() - 30_000),
    });

    expect(await readGithubUserAccess(USER)).toBeNull();
    expect(client.refreshUserTokens).not.toHaveBeenCalled();
  });

  it("retries a refused refresh once the failure is old enough", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      ...row(60_000),
      refreshError: "Could not reach GitHub",
      refreshErrorAt: new Date(Date.now() - 10 * 60_000),
    });
    client.refreshUserTokens.mockResolvedValue({
      accessToken: "ghu_new",
      refreshToken: "ghr_new",
      accessExpiresAt: new Date(Date.now() + 8 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60_000),
    });

    const access = await readGithubUserAccess(USER);

    expect(access?.accessToken).toBe("ghu_new");
    expect(db.githubUserToken.updateMany).toHaveBeenCalledWith({
      where: { userId: USER, encryptedRefreshToken: "enc:ghr_refresh" },
      data: expect.objectContaining({ refreshError: null, refreshErrorAt: null }),
    });
  });

  it("keeps a newer pair another caller stored when the old one is refused", async () => {
    const newer = {
      ...row(4 * 60 * 60_000),
      encryptedAccessToken: "enc:ghu_newer",
      encryptedRefreshToken: "enc:ghr_newer",
    };
    db.githubUserToken.findUnique
      .mockResolvedValueOnce(row(60_000))
      .mockResolvedValueOnce(row(60_000))
      .mockResolvedValueOnce(newer);
    db.githubUserToken.updateMany.mockResolvedValueOnce({ count: 0 });
    client.refreshUserTokens.mockRejectedValue(
      new GithubApiError("The refresh token passed is incorrect or expired.", 0),
    );

    const access = await readGithubUserAccess(USER);

    expect(access?.accessToken).toBe("ghu_newer");
  });

  it("is null without a stored token", async () => {
    db.githubUserToken.findUnique.mockResolvedValue(null);
    expect(await readGithubUserAccess(USER)).toBeNull();
  });
});

describe("readGithubAppStatus", () => {
  it("keeps the linked account visible with why renewal failed", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      login: "octocat",
      accessExpiresAt: NOW,
      refreshError: "GitHub refused to renew this connection: Bad credentials",
    });

    const status = await readGithubAppStatus(USER);

    expect(status.authorized).toEqual({
      login: "octocat",
      expiresAt: NOW,
      error: "GitHub refused to renew this connection: Bad credentials",
    });
  });
});

// ─── Installations ──────────────────────────────────────────────────────────

describe("syncGithubInstallations", () => {
  it("upserts what GitHub lists and drops access the account lost", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      userId: USER,
      encryptedAccessToken: "enc:ghu_access",
      encryptedRefreshToken: "enc:ghr",
      accessExpiresAt: new Date(Date.now() + 4 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      login: "octocat",
    });
    client.listInstallations.mockResolvedValue([INSTALLATION]);
    client.listInstallationRepositories.mockResolvedValue(["saale", "web"]);
    db.githubInstallation.upsert.mockResolvedValue({ id: "row-1" });

    await syncGithubInstallations(USER);

    expect(client.listInstallationRepositories).toHaveBeenCalledWith("ghu_access", "1234");
    expect(db.githubInstallation.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { installationId: "1234" },
        create: expect.objectContaining({
          accountLogin: "acme",
          repositorySelection: "selected",
          repositories: ["saale", "web"],
        }),
      }),
    );
    expect(db.githubInstallationAccess.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId_installationId: { userId: USER, installationId: "row-1" } },
      }),
    );
    expect(db.githubInstallationAccess.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: USER,
        installationId: { notIn: ["row-1"] },
        lastSeenAt: { lt: expect.any(Date) },
      },
    });
  });

  it("spends the repository budget on reads, not on installations walked", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      userId: USER,
      encryptedAccessToken: "enc:ghu_access",
      encryptedRefreshToken: "enc:ghr",
      accessExpiresAt: new Date(Date.now() + 4 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      login: "octocat",
    });
    // An account with many "all repositories" installs would have used up a cap
    // that counted installations, and the one that needs its list read would be
    // skipped — which is why the counter follows the reads.
    const grantedEverything = Array.from({ length: 50 }, (_, index) => ({
      installationId: `${1000 + index}`,
      accountLogin: `acct-${index}`,
      accountType: "Organization",
      repositorySelection: "all",
      permissions: null,
      suspended: false,
    }));
    client.listInstallations.mockResolvedValue([
      ...grantedEverything,
      { ...INSTALLATION, installationId: "1234" },
    ]);
    client.listInstallationRepositories.mockResolvedValue(["saale"]);
    db.githubInstallation.upsert.mockResolvedValue({ id: "row-1" });

    await syncGithubInstallations(USER);

    expect(client.listInstallationRepositories).toHaveBeenCalledTimes(1);
    expect(client.listInstallationRepositories).toHaveBeenCalledWith("ghu_access", "1234");
  });

  it("does not list repositories of an installation granted everything", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      userId: USER,
      encryptedAccessToken: "enc:ghu_access",
      encryptedRefreshToken: "enc:ghr",
      accessExpiresAt: new Date(Date.now() + 4 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      login: "octocat",
    });
    client.listInstallations.mockResolvedValue([{ ...INSTALLATION, repositorySelection: "all" }]);
    db.githubInstallation.upsert.mockResolvedValue({ id: "row-1" });

    await syncGithubInstallations(USER);

    expect(client.listInstallationRepositories).not.toHaveBeenCalled();
  });
});

describe("readGithubInstallationRepositories", () => {
  const accessRow = (suspended = false) => ({
    userId: USER,
    installationId: "row-1",
    installation: {
      id: "row-1",
      installationId: "1234",
      accountLogin: "Acme",
      accountType: "Organization",
      repositorySelection: "selected",
      repositories: ["saale"],
      suspendedAt: suspended ? new Date() : null,
    },
  });

  const freshToken = () => ({
    userId: USER,
    encryptedAccessToken: "enc:ghu_access",
    encryptedRefreshToken: "enc:ghr",
    accessExpiresAt: new Date(Date.now() + 4 * 60 * 60_000),
    refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    login: "octocat",
  });

  it("answers with the set the installation covers, and nothing else", async () => {
    db.githubInstallationAccess.findFirst.mockResolvedValue(accessRow());
    db.githubUserToken.findUnique.mockResolvedValue(freshToken());
    client.listInstallationRepositoryRefs.mockResolvedValue([
      { id: "10", name: "saale", fullName: "acme/saale" },
      { id: "11", name: "site", fullName: "acme/site" },
    ]);

    const repositories = await readGithubInstallationRepositories(USER, "1234");

    expect(repositories).toEqual({
      installationId: "1234",
      accountLogin: "Acme",
      accountType: "Organization",
      selection: "selected",
      installed: [
        { id: "10", name: "saale", fullName: "acme/saale" },
        { id: "11", name: "site", fullName: "acme/site" },
      ],
    });
    // It reads with the account's own token, so GitHub answers for this person.
    expect(client.listInstallationRepositoryRefs).toHaveBeenCalledWith("ghu_access", "1234");
  });

  it("finds the installation by GitHub's id, which is what the card sends", async () => {
    db.githubInstallationAccess.findFirst.mockResolvedValue(accessRow());
    db.githubUserToken.findUnique.mockResolvedValue(freshToken());
    client.listInstallationRepositoryRefs.mockResolvedValue([]);

    await readGithubInstallationRepositories(USER, "1234");

    expect(db.githubInstallationAccess.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: USER, installation: { installationId: "1234" } },
      }),
    );
  });

  it("refuses an installation another account holds", async () => {
    db.githubInstallationAccess.findFirst.mockResolvedValue(null);

    await expect(readGithubInstallationRepositories(USER, "1234")).rejects.toThrow(/no access/);
    expect(client.listInstallationRepositoryRefs).not.toHaveBeenCalled();
  });

  it("refuses a suspended installation", async () => {
    db.githubInstallationAccess.findFirst.mockResolvedValue(accessRow(true));

    await expect(readGithubInstallationRepositories(USER, "1234")).rejects.toThrow(/suspended/);
  });
});

describe("the app's permissions against Saale's needs", () => {
  it("reports what the saved app was registered without", async () => {
    db.githubApp.findUnique.mockResolvedValue({
      ...APP_ROW,
      permissions: { contents: "write", pull_requests: "write" },
    });

    const summary = await readGithubAppSummary();

    expect(summary?.missingPermissions.map((entry) => entry.name)).toEqual([
      "issues",
      "workflows",
      "actions",
      "checks",
      "metadata",
    ]);
  });

  it("re-reads GitHub rather than repeating what was saved months ago", async () => {
    // An admin who just granted the missing permission should see that the panel
    // agrees, not the verdict of the last save.
    db.githubApp.findUnique.mockResolvedValue({ ...APP_ROW, permissions: { contents: "write" } });
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
      permissions: {
        contents: "write",
        pull_requests: "write",
        issues: "read",
        workflows: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      },
    });

    const summary = await readGithubAppSummaryFresh();

    expect(summary?.missingPermissions).toEqual([]);
    expect(db.githubApp.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "global" } }),
    );
  });

  it("follows a rename GitHub made on its side", async () => {
    // The admin renamed the app on GitHub; the panel and the install link must
    // show the new slug without a re-save.
    db.githubApp.findUnique.mockResolvedValue({ ...APP_ROW });
    client.readAppIdentity.mockResolvedValue({
      slug: "saale-app",
      name: "Saale App",
      ownerLogin: "saale-org",
      permissions: { contents: "write" },
    });

    const summary = await readGithubAppSummaryFresh();

    expect(summary?.slug).toBe("saale-app");
    expect(summary?.name).toBe("Saale App");
    expect(summary?.ownerLogin).toBe("saale-org");
    expect(db.githubApp.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "global" },
        data: expect.objectContaining({
          slug: "saale-app",
          name: "Saale App",
          ownerLogin: "saale-org",
        }),
      }),
    );
  });

  it("writes nothing when GitHub says what was already stored", async () => {
    // The column is `jsonb`, so the row hands its keys back in Postgres' own
    // order rather than GitHub's. Equal sets must therefore not reach the table:
    // the panel reads this on every open, and an update would bump `updatedAt`.
    db.githubApp.findUnique.mockResolvedValue({
      ...APP_ROW,
      permissions: { metadata: "read", checks: "read", workflows: "write" },
    });
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
      permissions: { workflows: "write", checks: "read", metadata: "read" },
    });

    const summary = await readGithubAppSummaryFresh();

    expect(summary?.permissions).toEqual({ workflows: "write", checks: "read", metadata: "read" });
    expect(db.githubApp.update).not.toHaveBeenCalled();
  });

  it("reports the row's set when GitHub answers without one", async () => {
    // Same rule as the save path: the row is what the panel renders from, and a
    // permission map GitHub left out is not the same as having none.
    db.githubApp.findUnique.mockResolvedValue({ ...APP_ROW, permissions: { contents: "write" } });
    client.readAppIdentity.mockResolvedValue({
      slug: "saale",
      name: "Saale",
      ownerLogin: "askguenther",
    });

    const summary = await readGithubAppSummaryFresh();

    expect(summary?.permissions).toEqual({ contents: "write" });
    expect(summary?.missingPermissions.map((entry) => entry.name)).toEqual([
      "pull_requests",
      "issues",
      "workflows",
      "actions",
      "checks",
      "metadata",
    ]);
    expect(db.githubApp.update).not.toHaveBeenCalled();
  });

  it("keeps the stored set when GitHub cannot be asked", async () => {
    db.githubApp.findUnique.mockResolvedValue({ ...APP_ROW, permissions: { contents: "write" } });
    client.readAppIdentity.mockRejectedValue(new GithubApiError("Bad credentials", 401));

    const summary = await readGithubAppSummaryFresh();

    expect(summary?.permissions).toEqual({ contents: "write" });
    expect(summary?.missingPermissions.map((entry) => entry.name)).toContain("metadata");
  });
});

describe("githubInstallationForOwner", () => {
  it("matches the account name case-insensitively and skips suspended ones", async () => {
    db.githubInstallationAccess.findFirst.mockResolvedValue({
      installation: {
        id: "row-1",
        installationId: "1234",
        accountLogin: "Acme",
        accountType: "Organization",
        repositorySelection: "selected",
        repositories: ["saale"],
        suspendedAt: null,
      },
    });

    const found = await githubInstallationForOwner(USER, "acme");
    expect(found?.installationId).toBe("1234");
    // The internal row id travels along, so the caller mints without a second read.
    expect(found?.rowId).toBe("row-1");
    expect(db.githubInstallationAccess.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER,
          installation: expect.objectContaining({
            accountLogin: { equals: "acme", mode: "insensitive" },
          }),
        }),
      }),
    );

    db.githubInstallationAccess.findFirst.mockResolvedValue(null);
    expect(await githubInstallationForOwner(USER, "acme-labs")).toBeNull();
    expect(await githubInstallationForOwner(USER, "  ")).toBeNull();
  });
});

// ─── Minting ────────────────────────────────────────────────────────────────

describe("mintGithubInstallationToken", () => {
  const accessRow = (suspended: boolean) => ({
    userId: USER,
    installationId: "row-1",
    installation: {
      installationId: "1234",
      accountLogin: "acme",
      suspendedAt: suspended ? new Date() : null,
    },
  });

  it("refuses an installation the account has no access to", async () => {
    db.githubInstallationAccess.findUnique.mockResolvedValue(null);

    await expect(
      mintGithubInstallationToken({ userId: USER, installationId: "row-2" }),
    ).rejects.toThrow(/no access/);
    expect(client.createInstallationToken).not.toHaveBeenCalled();
  });

  it("refuses a suspended installation", async () => {
    db.githubInstallationAccess.findUnique.mockResolvedValue(accessRow(true));

    await expect(
      mintGithubInstallationToken({ userId: USER, installationId: "row-1" }),
    ).rejects.toThrow(/suspended/);
  });

  it("narrows the token and caches it for the next call", async () => {
    db.githubInstallationAccess.findUnique.mockResolvedValue(accessRow(false));
    client.createInstallationToken.mockResolvedValue({
      token: "ghs_narrow",
      expiresAt: new Date(Date.now() + 60 * 60_000),
    });

    const scope = { repositories: ["saale"], permissions: { contents: "write" as const } };
    const first = await mintGithubInstallationToken({
      userId: USER,
      installationId: "row-1",
      scope,
    });
    const second = await mintGithubInstallationToken({
      userId: USER,
      installationId: "row-1",
      scope,
    });

    expect(client.createInstallationToken).toHaveBeenCalledTimes(1);
    expect(client.createInstallationToken).toHaveBeenCalledWith({
      jwt: "jwt-1",
      installationId: "1234",
      scope: { repositories: ["saale"], permissions: { contents: "write" } },
    });
    expect(second.token).toBe(first.token);
    expect(first.token).toBe("ghs_narrow");
  });

  it("keeps a differently scoped token apart from the cached one", async () => {
    db.githubInstallationAccess.findUnique.mockResolvedValue(accessRow(false));
    client.createInstallationToken.mockResolvedValue({
      token: "ghs_other",
      expiresAt: new Date(Date.now() + 60 * 60_000),
    });

    await mintGithubInstallationToken({
      userId: USER,
      installationId: "row-1",
      scope: { repositories: ["saale"] },
    });
    await mintGithubInstallationToken({
      userId: USER,
      installationId: "row-1",
      scope: { repositories: ["web"] },
    });

    expect(client.createInstallationToken).toHaveBeenCalledTimes(2);
  });
});

// ─── Forgetting ─────────────────────────────────────────────────────────────

describe("signOut and delete", () => {
  it("signing out drops the token and this account's access, not the installations", async () => {
    await signOutGithubApp(USER);

    expect(db.githubUserToken.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
    expect(db.githubInstallationAccess.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER },
    });
    expect(db.githubInstallation.deleteMany).not.toHaveBeenCalled();
  });

  it("deleting the app drops everything that depended on it", async () => {
    await deleteGithubApp();

    expect(db.githubUserToken.deleteMany).toHaveBeenCalled();
    expect(db.githubInstallationAccess.deleteMany).toHaveBeenCalled();
    expect(db.githubInstallation.deleteMany).toHaveBeenCalled();
    expect(db.githubApp.deleteMany).toHaveBeenCalledWith({ where: { id: "global" } });
  });
});

// ─── Refreshing what GitHub says ────────────────────────────────────────────

describe("refreshGithubInstallations", () => {
  it("asks GitHub once, then trusts the answer for a minute", async () => {
    db.githubUserToken.findUnique.mockResolvedValue({
      userId: USER,
      encryptedAccessToken: "enc:ghu_access",
      encryptedRefreshToken: "enc:ghr",
      accessExpiresAt: new Date(Date.now() + 4 * 60 * 60_000),
      refreshExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      login: "octocat",
    });
    client.listInstallations.mockResolvedValue([]);

    await refreshGithubInstallations(USER);
    await refreshGithubInstallations(USER);

    expect(client.listInstallations).toHaveBeenCalledTimes(1);
  });
});
