import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** In-memory stand-in for the Redis client the login transport uses. */
class FakeRedis {
  values = new Map<string, string>();
  lists = new Map<string, string[]>();

  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.values.set(key, value);
    return "OK";
  }
  async del(...keys: string[]) {
    let removed = 0;
    for (const key of keys) {
      if (this.values.delete(key)) removed++;
      if (this.lists.delete(key)) removed++;
    }
    return removed;
  }
  async rpush(key: string, value: string) {
    const list = this.lists.get(key) ?? [];
    list.push(value);
    this.lists.set(key, list);
    return list.length;
  }
  async lpop(key: string) {
    const list = this.lists.get(key);
    if (!list || list.length === 0) return null;
    return list.shift() ?? null;
  }
  multi() {
    const queue: (() => unknown)[] = [];
    const chain = {
      set: (key: string, value: string) => {
        queue.push(() => this.set(key, value));
        return chain;
      },
      expire: (key: string) => {
        queue.push(() => (this.values.has(key) ? 1 : 0));
        return chain;
      },
      exec: async () => {
        for (const operation of queue) await operation();
        return [];
      },
    };
    return chain;
  }
}

const redis = new FakeRedis();
vi.mock("@/lib/redis", () => ({
  getRedis: () => redis,
}));

/** The lifecycle hook the flow calls once the sign-in settles. */
const disposeRuntime = vi.fn(async () => {});

/**
 * A stand-in for Pi's runtime whose `login` runs the real interaction protocol:
 * it prompts, waits for the answer, and only then resolves.
 */
const createRuntime = vi.fn();
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: {
    create: async (...args: unknown[]) => ({
      ...(await createRuntime(...args)),
      dispose: disposeRuntime,
    }),
  },
}));

/** The credential store the login flow is given; its writes are recorded. */
const storeModify = vi.fn();
vi.mock("@/lib/providers/llama", () => ({
  LLAMA_CPP_PROVIDER_ID: "llama.cpp",
  registerLlamaProvider: vi.fn().mockResolvedValue(undefined),
  refreshLlamaProvider: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/providers/credential-store", () => ({
  createProviderCredentialStore: () => ({
    read: async () => undefined,
    list: async () => [],
    modify: storeModify,
    delete: async () => undefined,
  }),
}));

import * as llama from "@/lib/providers/llama";
import {
  answerProviderLogin,
  cancelProviderLogin,
  readProviderLogin,
  startProviderLogin,
} from "@/lib/providers/login";

type LoginState = NonNullable<Awaited<ReturnType<typeof readProviderLogin>>>;

/** The state once it satisfies `predicate`. */
async function waitFor(
  id: string,
  predicate: (state: LoginState) => boolean,
  scope: { kind: "user"; userId: string } | { kind: "global" } = {
    kind: "user",
    userId: "user-1",
  },
): Promise<LoginState> {
  let found: LoginState | undefined;
  await vi.waitFor(
    async () => {
      const state = await readProviderLogin(scope, id);
      if (state && predicate(state)) found = state;
      // The flow looks for an answer once per poll, so step that timer rather
      // than waiting out the interval.
      else await vi.advanceTimersByTimeAsync(250);
      expect(found).toBeDefined();
    },
    { interval: 1, timeout: 2000 },
  );
  return found!;
}

const userScope = { kind: "user" as const, userId: "user-1" };

describe("provider sign-in transport", () => {
  // The flow polls for an answer every 250ms; fake timers step through the
  // wait instead of sitting in it.
  beforeEach(() => {
    vi.useFakeTimers();
    redis.values.clear();
    redis.lists.clear();
    createRuntime.mockReset();
    disposeRuntime.mockClear();
    storeModify.mockReset();
    storeModify.mockImplementation(async (_providerId, fn) => {
      const credential = await fn(undefined);
      return credential;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drives Pi's prompt, stores what it answered, and reports success", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: {
          prompt: (prompt: { type: string; message: string }) => Promise<string>;
          notify: (event: { type: string; message?: string }) => void;
        },
      ) => {
        interaction.notify({ type: "progress", message: "Opening the provider" });
        const key = await interaction.prompt({ type: "secret", message: "Enter the API key" });
        await interaction.prompt({ type: "text", message: "Enter the account id" });
        return { type: "api_key", key };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "cloudflare-ai-gateway",
      authType: "api_key",
    });

    const first = await waitFor(id, (state) => state.prompt !== null);
    expect(first.providerId).toBe("cloudflare-ai-gateway");
    expect(first.prompt).toMatchObject({ seq: 1, kind: "secret", message: "Enter the API key" });
    // Started and still running: the browser sees the flow, not a blank state.
    expect(first.status).toBe("pending");
    expect(first.events).toContainEqual({ kind: "progress", message: "Opening the provider" });

    await answerProviderLogin(userScope, id, first.prompt!.seq, "cf-key");

    // The flow moved on to its next question.
    const second = await waitFor(id, (state) => state.prompt?.seq === 2);
    expect(second.prompt).toMatchObject({ kind: "text", message: "Enter the account id" });

    await answerProviderLogin(userScope, id, second.prompt!.seq, "account-1");

    const done = await waitFor(id, (state) => state.status !== "pending");
    expect(done.status).toBe("succeeded");
    expect(done.prompt).toBeNull();
    expect(done.error).toBeNull();
  });

  // llama.cpp is an extension provider, so the sign-in runtime registers it
  // before the flow can reach its auth, and asks the server for its models
  // once the credential is stored.
  it("registers llama.cpp before signing in and refreshes its models", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async () => ({
        type: "api_key",
        key: "local",
        env: { LLAMA_BASE_URL: "http://127.0.0.1:9931" },
      }),
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "llama.cpp",
      authType: "api_key",
    });
    const done = await waitFor(id, (state) => state.status !== "pending");

    expect(done.status).toBe("succeeded");
    expect(llama.registerLlamaProvider).toHaveBeenCalledTimes(1);
    expect(llama.refreshLlamaProvider).toHaveBeenCalledTimes(1);
    // The sign-in runtime shares the Redis models store, so the refresh's
    // catalog survives the runtime instead of dying with its in-memory one.
    expect(createRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ modelsStore: expect.any(Object) }),
    );
  });

  it("publishes the auth URL and the device code the flow emitted", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: {
          prompt: (prompt: { type: string; message: string }) => Promise<string>;
          notify: (event: unknown) => void;
        },
      ) => {
        interaction.notify({
          type: "device_code",
          userCode: "WDJB-MJHT",
          verificationUri: "https://example.com/device",
          expiresInSeconds: 900,
        });
        interaction.notify({
          type: "auth_url",
          url: "https://example.com/authorize?state=abc",
          instructions: "Sign in, then paste the redirect URL",
        });
        await interaction.prompt({ type: "manual_code", message: "Paste the redirect URL" });
        return { type: "oauth", refresh: "r", access: "a", expires: Date.now() + 3_600_000 };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "anthropic",
      authType: "oauth",
    });

    const state = await waitFor(id, (current) => current.prompt !== null);
    expect(state.events).toContainEqual({
      kind: "device_code",
      userCode: "WDJB-MJHT",
      verificationUri: "https://example.com/device",
      expiresInSeconds: 900,
    });
    expect(state.events).toContainEqual({
      kind: "auth_url",
      url: "https://example.com/authorize?state=abc",
      instructions: "Sign in, then paste the redirect URL",
    });
    expect(state.prompt).toMatchObject({ kind: "manual_code" });
  });

  it("reports a failure with the provider's own message", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async () => {
        throw new Error("OpenAI does not support api_key login");
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "openai-codex",
      authType: "api_key",
    });

    const state = await waitFor(id, (current) => current.status !== "pending");
    expect(state.status).toBe("failed");
    expect(state.error).toBe("OpenAI does not support api_key login");
  });

  it("stops a flow that is cancelled, and does not report it as a failure", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: { prompt: (prompt: { type: string; message: string }) => Promise<string> },
      ) => {
        // A prompt that is never answered  the user closes the sheet instead.
        await interaction.prompt({ type: "manual_code", message: "Paste the code" });
        return { type: "api_key", key: "never" };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "anthropic",
      authType: "oauth",
    });
    await waitFor(id, (state) => state.prompt !== null);

    await cancelProviderLogin(userScope, id);

    const state = await waitFor(id, (current) => current.status !== "pending");
    expect(state.status).toBe("cancelled");
    expect(state.error).toBeNull();
  });

  it("refuses an answer to a step the flow has already left", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: { prompt: (prompt: { type: string; message: string }) => Promise<string> },
      ) => {
        await interaction.prompt({ type: "text", message: "First" });
        await interaction.prompt({ type: "text", message: "Second" });
        return { type: "api_key", key: "k" };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "groq",
      authType: "api_key",
    });
    const first = await waitFor(id, (state) => state.prompt?.seq === 1);
    await answerProviderLogin(userScope, id, first.prompt!.seq, "one");

    const second = await waitFor(id, (state) => state.prompt?.seq === 2);
    // A stale tab answering step 1 must not answer step 2.
    await expect(answerProviderLogin(userScope, id, 1, "late")).rejects.toThrow(
      "no longer waiting for an answer",
    );
    expect(second.prompt?.seq).toBe(2);
  });

  it("keeps a user's sign-in invisible to another user", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: { prompt: (prompt: { type: string; message: string }) => Promise<string> },
      ) => {
        await interaction.prompt({ type: "text", message: "First" });
        return { type: "api_key", key: "k" };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "groq",
      authType: "api_key",
    });
    await waitFor(id, (state) => state.prompt !== null);

    await expect(
      readProviderLogin({ kind: "user", userId: "user-2" }, id),
    ).resolves.toBeUndefined();
    await expect(readProviderLogin({ kind: "global" }, id)).resolves.toBeUndefined();
  });

  it("gives each scope its own device id, and none of them the user id itself", async () => {
    const deviceIds: string[] = [];
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        _interaction: unknown,
        options: { getDeviceId: () => string },
      ) => {
        deviceIds.push(options.getDeviceId());
        return { type: "api_key", key: "k" };
      },
    }));

    // Twice for the user (the id must survive a restart), once for the global
    // configuration (which is a different installation).
    for (const scope of [userScope, { kind: "global" as const }, userScope]) {
      const id = await startProviderLogin({ scope, providerId: "openai", authType: "oauth" });
      await waitFor(id, (state) => state.status === "succeeded", scope);
    }

    expect(deviceIds).toHaveLength(3);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const deviceId of deviceIds) {
      expect(deviceId).toMatch(uuid);
      expect(deviceId).not.toContain("user-1");
    }
    expect(deviceIds[0]).toBe(deviceIds[2]);
    expect(deviceIds[0]).not.toBe(deviceIds[1]);
  });

  it("carries the option Pi picks by default on a select prompt", async () => {
    createRuntime.mockImplementation(async () => ({
      login: async (
        _providerId: string,
        _authType: string,
        interaction: { prompt: (prompt: unknown) => Promise<string> },
      ) => {
        await interaction.prompt({
          type: "select",
          message: "How do you want to sign in?",
          options: [
            { id: "headless", label: "Paste the code" },
            { id: "browser", label: "Sign in with a browser", description: "Opens a page" },
          ],
          default: "browser",
        });
        // A flow that offers no default sends none.
        await interaction.prompt({
          type: "select",
          message: "Which account?",
          options: [{ id: "personal", label: "Personal" }],
        });
        return { type: "oauth", refresh: "r", access: "a", expires: Date.now() + 3_600_000 };
      },
    }));

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "openai",
      authType: "oauth",
    });

    const first = await waitFor(id, (current) => current.prompt !== null);
    expect(first.prompt).toMatchObject({ kind: "select", defaultOption: "browser" });
    expect(first.prompt?.options?.map((option) => option.id)).toEqual(["headless", "browser"]);

    await answerProviderLogin(userScope, id, first.prompt!.seq, "browser");

    const second = await waitFor(id, (current) => current.prompt?.seq === 2);
    expect(second.prompt).toMatchObject({ kind: "select", message: "Which account?" });
    expect(second.prompt).not.toHaveProperty("defaultOption");
  });

  it("disposes the sign-in runtime once the flow settles", async () => {
    createRuntime
      .mockImplementationOnce(async () => ({
        login: async () => ({ type: "api_key", key: "k" }),
      }))
      .mockImplementationOnce(async () => ({
        login: async () => {
          throw new Error("OpenAI does not support api_key login");
        },
      }));

    const okId = await startProviderLogin({
      scope: userScope,
      providerId: "groq",
      authType: "api_key",
    });
    await waitFor(okId, (state) => state.status === "succeeded");
    expect(disposeRuntime).toHaveBeenCalledTimes(1);

    const failedId = await startProviderLogin({
      scope: userScope,
      providerId: "openai-codex",
      authType: "api_key",
    });
    await waitFor(failedId, (state) => state.status === "failed");
    expect(disposeRuntime).toHaveBeenCalledTimes(2);
  });

  it("reports a failure when no runtime can be built, with nothing to dispose", async () => {
    createRuntime.mockImplementationOnce(async () => {
      throw new Error("credentials unavailable");
    });

    const id = await startProviderLogin({
      scope: userScope,
      providerId: "groq",
      authType: "api_key",
    });

    const state = await waitFor(id, (current) => current.status !== "pending");
    expect(state.status).toBe("failed");
    expect(state.error).toBe("credentials unavailable");
    expect(disposeRuntime).not.toHaveBeenCalled();
  });
});
