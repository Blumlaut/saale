import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface Row {
  id: string;
  userId: string | null;
  provider: string;
  encryptedKey: string;
  encryptedCredential: string | null;
}

const rows = new Map<string, Row>();
let rowSeq = 0;

function keyOf(userId: string | null, provider: string): string {
  return `${userId ?? "global"}:${provider}`;
}

vi.mock("@/lib/db", () => ({
  prisma: {
    providerApiKey: {
      findMany: vi.fn(async ({ where }: { where: { userId: string | null } }) =>
        [...rows.values()].filter((row) => row.userId === where.userId),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { userId: string | null; provider: string } }) =>
          rows.get(keyOf(where.userId, where.provider)) ?? null,
      ),
      upsert: vi.fn(
        async (args: {
          where: { userId_provider: { userId: string; provider: string } };
          create: Omit<Row, "id">;
          update: Partial<Row>;
        }) => {
          const { userId, provider } = args.where.userId_provider;
          const existing = rows.get(keyOf(userId, provider));
          if (existing) Object.assign(existing, args.update);
          else rows.set(keyOf(userId, provider), { id: `row-${++rowSeq}`, ...args.create });
          return {};
        },
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = [...rows.values()].find((entry) => entry.id === where.id);
        if (row) Object.assign(row, data);
        return {};
      }),
      create: vi.fn(async ({ data }: { data: Omit<Row, "id"> }) => {
        rows.set(keyOf(data.userId, data.provider), { id: `row-${++rowSeq}`, ...data });
        return {};
      }),
      deleteMany: vi.fn(
        async ({ where }: { where: { userId: string | null; provider: string } }) => {
          rows.delete(keyOf(where.userId, where.provider));
          return { count: 1 };
        },
      ),
    },
    adminSettings: { findUnique: vi.fn(async () => null) },
  },
}));

const redisValues = new Map<string, string>();
vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    get: async (key: string) => redisValues.get(key) ?? null,
    set: async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && redisValues.has(key)) return null;
      redisValues.set(key, value);
      return "OK";
    },
    del: async (...keys: string[]) => {
      let removed = 0;
      for (const key of keys) if (redisValues.delete(key)) removed++;
      return removed;
    },
    eval: async (_script: string, _numKeys: number, key: string, token: string) => {
      if (redisValues.get(key) !== token) return 0;
      redisValues.delete(key);
      return 1;
    },
  }),
}));

// Stub out the detached catalog refresh so it does not race the fake server.
vi.mock("@/lib/providers/models-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers/models-store")>();
  return { ...actual, refreshModelCatalogInBackground: vi.fn() };
});

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { encrypt } from "@/lib/crypto";
import { buildAdminModelList, buildModelRuntime } from "@/lib/pi/models";
import { providerCatalog } from "@/lib/providers/catalog";
import { createProviderCredentialStore } from "@/lib/providers/credential-store";
import {
  LLAMA_CPP_PROVIDER_ID,
  refreshLlamaProvider,
  registerLlamaProvider,
} from "@/lib/providers/llama";
import { createModelsStore } from "@/lib/providers/models-store";

const scope = { kind: "user" as const, userId: "user-1" };
const SERVER_URL = "http://llama.local:1234";

/** What the fake llama-swap serves right now. */
const servedModels = ["Qwen3-32B"];

const fetchCalls: string[] = [];
const fetchMock = vi.fn(async (url: string) => {
  fetchCalls.push(String(url));
  const u = String(url);
  if (u.endsWith("/models")) {
    return {
      ok: true,
      json: async () => ({
        data: servedModels.map((id) => ({
          id,
          status: { value: "loaded" },
          meta: { n_ctx: 32768 },
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        })),
      }),
    };
  }
  if (u.includes("/props")) {
    return {
      ok: true,
      json: async () => ({
        chat_template_caps: { reasoning_effort_levels: ["low", "medium", "high"] },
      }),
    };
  }
  throw new Error(`Unexpected fetch: ${u}`);
});

beforeEach(() => {
  rows.clear();
  redisValues.clear();
  servedModels.splice(0, servedModels.length, "Qwen3-32B");
  fetchCalls.length = 0;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

async function buildRuntime(withModelsStore = true) {
  const runtime = await ModelRuntime.create({
    credentials: createProviderCredentialStore(scope),
    modelsPath: null,
    ...(withModelsStore ? { modelsStore: createModelsStore(scope) } : {}),
    refreshOnCreate: false,
  });
  await registerLlamaProvider(runtime);
  return runtime;
}

describe("llama.cpp sign-in through Saale's stores", () => {
  it("keeps the configured URL and discovers models with an empty key", async () => {
    // The sign-in runtime, as login.ts builds it: with the shared models
    // store, so the refresh after sign-in persists for the next runtime.
    const runtime = await buildRuntime();

    const answers = [SERVER_URL, ""];
    const credential = await runtime.login(LLAMA_CPP_PROVIDER_ID, "api_key", {
      signal: new AbortController().signal,
      async prompt() {
        return answers.shift() ?? "";
      },
      notify() {},
    });
    await refreshLlamaProvider(runtime);

    expect(credential).toEqual({ type: "api_key", env: { LLAMA_BASE_URL: SERVER_URL } });
    expect(fetchCalls.length).toBeGreaterThan(0);
    expect(fetchCalls.every((url) => url.startsWith(SERVER_URL))).toBe(true);
    expect(runtime.getModels(LLAMA_CPP_PROVIDER_ID)).toMatchObject([
      { id: "Qwen3-32B", baseUrl: `${SERVER_URL}/v1` },
    ]);
    await runtime.dispose();

    // A fresh runtime restores the catalog from the models store and still
    // talks to the configured server.
    const fresh = await buildRuntime();
    expect(fresh.getModels(LLAMA_CPP_PROVIDER_ID)).toMatchObject([
      { id: "Qwen3-32B", baseUrl: `${SERVER_URL}/v1` },
    ]);
    expect(
      providerCatalog(fresh).find((entry) => entry.id === LLAMA_CPP_PROVIDER_ID),
    ).toMatchObject({
      baseUrl: `${SERVER_URL}/v1`,
    });
    await fresh.refresh({ providers: [LLAMA_CPP_PROVIDER_ID], allowNetwork: true, force: true });
    expect(fetchCalls.every((url) => url.startsWith(SERVER_URL))).toBe(true);
    await fresh.dispose();
  });
});

describe("the admin's llama.cpp catalog", () => {
  /** The admin's llama.cpp sign-in: the router's URL lives in the credential. */
  function seedAdminCredential() {
    rows.set(keyOf(null, LLAMA_CPP_PROVIDER_ID), {
      id: "row-admin",
      userId: null,
      provider: LLAMA_CPP_PROVIDER_ID,
      encryptedKey: encrypt(""),
      encryptedCredential: encrypt(
        JSON.stringify({ type: "api_key", env: { LLAMA_BASE_URL: SERVER_URL } }),
      ),
    });
  }

  // Pi orders a provider's models by its own rules, so compare the set.
  const modelIds = (models: Array<{ provider: string; id: string }>) =>
    models.map((model) => `${model.provider}:${model.id}`).sort();

  it("lists a model the router added on the admin's next visit, and shares it with a user", async () => {
    seedAdminCredential();

    const admin = await buildAdminModelList();
    expect(modelIds(admin.models)).toEqual([`llama.cpp:Qwen3-32B`]);
    const user = await buildModelRuntime("user-1");
    expect(modelIds(user.models)).toEqual([`llama.cpp:Qwen3-32B`]);

    // The admin adds a model to the router and reloads the model page.
    servedModels.push("Muse-Glimmer-30B");
    const reloaded = await buildAdminModelList();
    expect(modelIds(reloaded.models)).toEqual([
      `llama.cpp:Muse-Glimmer-30B`,
      `llama.cpp:Qwen3-32B`,
    ]);

    // The same user has no credential of their own: they read the catalog the
    // admin's refresh just wrote.
    const later = await buildModelRuntime("user-1");
    expect(modelIds(later.models)).toEqual([`llama.cpp:Muse-Glimmer-30B`, `llama.cpp:Qwen3-32B`]);
  });
});
