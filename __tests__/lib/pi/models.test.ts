import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Prisma
vi.mock("@/lib/db", () => ({
  prisma: {
    providerApiKey: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    adminSettings: {
      findUnique: vi.fn(),
    },
  },
}));

// Mock crypto
vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn(),
}));

// Mock ModelRuntime
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: {
    create: vi.fn(),
  },
}));

vi.mock("@/lib/providers/models-store", () => ({
  createModelsStore: vi.fn(() => ({ kind: "models-store" })),
  refreshModelCatalogInBackground: vi.fn(),
}));

vi.mock("@/lib/providers/llama", () => ({
  LLAMA_CPP_PROVIDER_ID: "llama.cpp",
  registerLlamaProvider: vi.fn().mockResolvedValue(undefined),
  refreshLlamaProvider: vi.fn().mockResolvedValue(undefined),
}));

import * as db from "@/lib/db";
import * as crypto from "@/lib/crypto";
import * as pi from "@earendil-works/pi-coding-agent";
import * as llama from "@/lib/providers/llama";
import * as modelsStore from "@/lib/providers/models-store";
import { buildAdminModelList, buildGlobalModelRuntime, buildModelRuntime } from "@/lib/pi/models";

/** Stub the `/models` listing an OpenAI-compatible endpoint returns. */
function stubModelListing(ids: string[]): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: ids.map((id) => ({ id })) }),
    }),
  );
}

/** One model as Pi's availability snapshot returns it. */
function catalogModel(overrides: Record<string, unknown> = {}) {
  return {
    provider: "anthropic",
    id: "claude-sonnet",
    name: "Claude Sonnet",
    reasoning: true,
    contextWindow: 200_000,
    input: ["text", "image"],
    ...overrides,
  };
}

/** One endpoint row, as the runtime reads it. */
function endpointRow(overrides: Record<string, unknown>, userId: string | null) {
  return {
    id: "key-1",
    userId,
    provider: "custom",
    label: "",
    baseUrl: "http://localhost:8080/v1",
    encryptedKey: "enc(key-1)",
    contextWindow: null,
    maxOutputTokens: null,
    modelCapabilities: null,
    ...overrides,
  };
}

/** The endpoint rows a scope reads: the user's own, and the global ones. */
function stubEndpointRows(
  userRows: Array<Record<string, unknown>>,
  globalRows: Array<Record<string, unknown>> = [],
) {
  vi.mocked(db.prisma.providerApiKey.findMany).mockImplementation((async (args: {
    where: { userId: string | null };
  }) =>
    (args.where.userId === null ? globalRows : userRows).map((row) =>
      endpointRow(row, args.where.userId),
    )) as never);
}

/**
 * One endpoint, in the user's scope unless `scope` says it is the admin's.
 * `stubEndpointRow()` with no argument means no endpoint at all.
 */
function stubEndpointRow(overrides?: Record<string, unknown>, scope: "user" | "global" = "user") {
  if (overrides === undefined) {
    stubEndpointRows([], []);
    return;
  }
  stubEndpointRows(scope === "user" ? [overrides] : [], scope === "global" ? [overrides] : []);
}

/** The runtime the SDK would return, with only what Saale uses. */
function stubRuntime(overrides: Record<string, unknown> = {}) {
  const runtime = {
    getAvailableSnapshot: vi.fn().mockReturnValue([]),
    getAvailableOfType: vi.fn().mockResolvedValue([]),
    getModel: vi.fn(),
    setRuntimeApiKey: vi.fn().mockResolvedValue(undefined),
    getProvider: vi.fn(),
    registerProvider: vi.fn(),
    ...overrides,
  };
  vi.mocked(pi.ModelRuntime.create).mockResolvedValue(runtime as never);
  return runtime;
}

describe("buildModelRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    vi.mocked(db.prisma.providerApiKey.findMany).mockResolvedValue([] as never);
    vi.mocked(db.prisma.providerApiKey.findFirst).mockResolvedValue(null as never);
    vi.mocked(db.prisma.providerApiKey.findUnique).mockResolvedValue(null as never);
    vi.mocked(db.prisma.adminSettings.findUnique).mockResolvedValue(null);
    vi.mocked(crypto.decrypt).mockReturnValue("");

    stubRuntime();
  });

  it("creates a runtime", async () => {
    const result = await buildModelRuntime("user-1");

    expect(pi.ModelRuntime.create).toHaveBeenCalled();
    expect(result.modelRuntime).toBeDefined();
    expect(result.models).toEqual([]);
  });

  // llama.cpp ships as a built-in extension, so ModelRuntime.create() never
  // registers it; every Saale runtime has to register it itself.
  it("registers Pi's llama.cpp provider", async () => {
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");

    expect(llama.registerLlamaProvider).toHaveBeenCalledWith(runtime);
  });

  // The SDK's default runtime reads the host's ~/.pi/agent/{auth,models}.json.
  // On a server those belong to whoever installed Pi there, so a default
  // runtime would serve tenants the operator's keys and private endpoints.
  it("is built without the host's credential or catalog files", async () => {
    await buildModelRuntime("user-1");

    const options = vi.mocked(pi.ModelRuntime.create).mock.calls[0]![0] as {
      credentials?: unknown;
      modelsPath?: unknown;
    };
    expect(options.credentials).toMatchObject({
      read: expect.any(Function),
      list: expect.any(Function),
      modify: expect.any(Function),
      delete: expect.any(Function),
    });
    expect(options.modelsPath).toBeNull();
  });

  // Pi's own catalog refresh is what keeps a provider's model list current
  // without shipping a new package; Saale answers from the cached overlay and
  // refreshes it detached, so a fetch never delays a request.
  it("reads the shared catalog cache and refreshes it in the background", async () => {
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");

    const options = vi.mocked(pi.ModelRuntime.create).mock.calls[0]![0] as {
      modelsStore?: unknown;
      allowModelNetwork?: unknown;
    };
    expect(options.modelsStore).toEqual({ kind: "models-store" });
    expect(modelsStore.createModelsStore).toHaveBeenCalledWith({ kind: "user", userId: "user-1" });
    expect(options.allowModelNetwork).toBe(false);
    expect(modelsStore.refreshModelCatalogInBackground).toHaveBeenCalledWith(runtime);
  });

  it("carries what Pi's catalog knows about each model into the UI list", async () => {
    stubRuntime({
      getAvailableSnapshot: vi.fn().mockReturnValue([
        catalogModel(),
        catalogModel({
          provider: "groq",
          id: "llama",
          name: "Llama",
          reasoning: false,
          input: ["text"],
          contextWindow: 131_072,
        }),
      ]),
    });

    const { models } = await buildModelRuntime("user-1");

    expect(models).toEqual([
      {
        provider: "anthropic",
        id: "claude-sonnet",
        name: "Claude Sonnet",
        reasoning: true,
        contextWindow: 200_000,
        vision: true,
      },
      {
        provider: "groq",
        id: "llama",
        name: "Llama",
        reasoning: false,
        contextWindow: 131_072,
        vision: false,
      },
    ]);
  });

  it("filters models with the admin's global configuration", async () => {
    vi.mocked(db.prisma.adminSettings.findUnique).mockResolvedValue({
      globalProviderModels: {
        groq: { enabled: false },
        openai: { enabled: true, models: ["gpt-5"] },
      },
    } as never);
    stubRuntime({
      getAvailableSnapshot: vi
        .fn()
        .mockReturnValue([
          catalogModel({ provider: "groq", id: "llama" }),
          catalogModel({ provider: "openai", id: "gpt-5" }),
          catalogModel({ provider: "openai", id: "gpt-4" }),
          catalogModel({ provider: "anthropic", id: "claude-sonnet" }),
        ]),
    });

    const { models } = await buildModelRuntime("user-1");

    // A disabled provider is gone, an allowlisted provider keeps only its list,
    // and a provider the admin never mentioned stays available.
    expect(models.map((m) => `${m.provider}:${m.id}`)).toEqual([
      "openai:gpt-5",
      "anthropic:claude-sonnet",
    ]);
  });

  it("keeps every model of a provider whose entry holds no allowlist", async () => {
    // The shape a Save used to write for providers nobody had toggled. It must
    // mean "no restriction": reading it as "everything off" hid a local
    // endpoint's models from every picker, and from the admin list that could
    // switch them back on.
    vi.mocked(db.prisma.adminSettings.findUnique).mockResolvedValue({
      globalProviderModels: {
        custom: { enabled: true, models: [] },
        groq: { enabled: true },
      },
    } as never);
    stubRuntime({
      getAvailableSnapshot: vi
        .fn()
        .mockReturnValue([
          catalogModel({ provider: "custom", id: "Qwen3-VL-8B" }),
          catalogModel({ provider: "groq", id: "llama" }),
        ]),
    });

    const { models } = await buildModelRuntime("user-1");

    expect(models.map((m) => `${m.provider}:${m.id}`)).toEqual([
      "custom:Qwen3-VL-8B",
      "groq:llama",
    ]);
  });

  it("lists models the admin switched off when building the admin's own list", async () => {
    vi.mocked(db.prisma.adminSettings.findUnique).mockResolvedValue({
      globalProviderModels: {
        groq: { enabled: false },
        openai: { enabled: true, models: ["gpt-5"] },
      },
    } as never);
    stubRuntime({
      getAvailableSnapshot: vi
        .fn()
        .mockReturnValue([
          catalogModel({ provider: "groq", id: "llama" }),
          catalogModel({ provider: "openai", id: "gpt-5" }),
          catalogModel({ provider: "openai", id: "gpt-4" }),
        ]),
    });

    // What a user can pick…
    const user = await buildModelRuntime("user-1");
    expect(user.models.map((m) => `${m.provider}:${m.id}`)).toEqual(["openai:gpt-5"]);

    // …and what the admin page must show to be able to switch them back on.
    const admin = await buildAdminModelList();
    expect(admin.models.map((m) => `${m.provider}:${m.id}`)).toEqual([
      "groq:llama",
      "openai:gpt-5",
      "openai:gpt-4",
    ]);
  });

  // The admin switches on what the page shows, so a model the router added has
  // to be listed before the page answers.
  it("asks llama.cpp live for the admin's list and reads the cache for a user's", async () => {
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");
    expect(llama.refreshLlamaProvider).not.toHaveBeenCalled();

    await buildAdminModelList();
    expect(llama.refreshLlamaProvider).toHaveBeenCalledWith(
      runtime,
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
  });

  it("skips the live llama.cpp refresh under PI_OFFLINE", async () => {
    vi.stubEnv("PI_OFFLINE", "1");

    await buildAdminModelList();

    expect(llama.refreshLlamaProvider).not.toHaveBeenCalled();
  });

  it("registers a model the endpoint says generates images as an image model", async () => {
    stubEndpointRow({ encryptedKey: "enc()" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: "qwen3", architecture: { output_modalities: ["text"] } },
            { id: "flux", architecture: { output_modalities: ["image"] } },
          ],
        }),
      }),
    );
    const runtime = stubRuntime();

    const { models } = await buildModelRuntime("user-1");

    expect(runtime.registerProvider).toHaveBeenCalledWith(
      "custom",
      expect.objectContaining({
        models: [
          expect.objectContaining({ id: "qwen3" }),
          expect.objectContaining({ id: "flux", type: "image", api: "openai-images" }),
        ],
        images: { "openai-images": { generateImages: expect.any(Function) } },
      }),
    );
    // An image model is never offered as a chat model.
    expect(models.map((model) => `${model.provider}:${model.id}`)).toEqual(["custom:qwen3"]);
  });

  // Pi keeps image models off its chat list, so a discovery that only reported
  // chat models left the admin's switches without the one list that can turn an
  // image model on.
  it("lists the image models beside the chat models for the admin to switch on", async () => {
    stubEndpointRows([{ encryptedKey: "enc()" }], [{ encryptedKey: "enc()" }]);
    stubModelListing(["qwen3"]);
    stubRuntime({
      getAvailableOfType: vi.fn().mockResolvedValue([
        {
          provider: "custom",
          id: "flux",
          name: "flux",
          input: ["text", "image"],
        },
      ]),
    });

    const { models } = await buildAdminModelList();

    expect(models).toEqual([
      expect.objectContaining({ provider: "custom", id: "qwen3" }),
      expect.objectContaining({
        provider: "custom",
        id: "flux",
        name: "flux",
        vision: true,
        image: true,
      }),
    ]);
  });

  it("keeps a model the user marked as text-generating off the image list", async () => {
    stubEndpointRow({
      encryptedKey: "enc()",
      modelCapabilities: { flux: { image: false } },
    });
    stubModelListing(["flux"]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: "flux", architecture: { output_modalities: ["image"] } }],
        }),
      }),
    );

    const { models } = await buildModelRuntime("user-1");

    expect(models.map((model) => `${model.provider}:${model.id}`)).toEqual(["custom:flux"]);
  });

  it("registers a model the user marked as image-generating the same way", async () => {
    stubEndpointRow({
      encryptedKey: "enc()",
      modelCapabilities: { "sd-cpp-local": { image: true } },
    });
    stubModelListing(["sd-cpp-local", "qwen3"]);
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");

    expect(runtime.registerProvider).toHaveBeenCalledWith(
      "custom",
      expect.objectContaining({
        models: expect.arrayContaining([
          expect.objectContaining({ id: "sd-cpp-local", type: "image" }),
        ]),
      }),
    );
  });

  // The one thing a diffusion server may not implement: taking a picture back.
  it("says an image model takes no reference picture when the user turned that off", async () => {
    stubEndpointRow({
      encryptedKey: "enc()",
      modelCapabilities: { sd: { image: true, imageInput: false } },
    });
    stubModelListing(["sd"]);
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");

    expect(runtime.registerProvider).toHaveBeenCalledWith(
      "custom",
      expect.objectContaining({
        models: [expect.objectContaining({ id: "sd", type: "image", input: ["text"] })],
      }),
    );
  });

  it("prefers the user's own endpoint over the global one", async () => {
    stubEndpointRows(
      [{ baseUrl: "http://user-host:8080/v1" }],
      [{ baseUrl: "http://global-host:8080/v1" }],
    );
    stubModelListing(["local-model"]);
    const runtime = stubRuntime();

    await buildModelRuntime("user-1");

    expect(runtime.registerProvider).toHaveBeenCalledWith(
      "custom",
      expect.objectContaining({ baseUrl: "http://user-host:8080/v1" }),
    );
  });

  it("inherits the global endpoint for a user who has none of their own", async () => {
    // An admin's local endpoint is usable by everyone, so its models have to be
    // registered for everyone  reading only the user's own row hid them.
    stubEndpointRows(
      [],
      [
        {
          baseUrl: "http://global-host:8080/v1",
          encryptedKey: "enc()",
          contextWindow: 4096,
          maxOutputTokens: 1024,
        },
      ],
    );
    stubModelListing(["local-model"]);
    const runtime = stubRuntime();

    const { models } = await buildModelRuntime("user-1");

    expect(runtime.registerProvider).toHaveBeenCalledWith(
      "custom",
      expect.objectContaining({
        baseUrl: "http://global-host:8080/v1",
        models: [
          expect.objectContaining({ id: "local-model", contextWindow: 4096, maxTokens: 1024 }),
        ],
      }),
    );
    // …and the models reach the list the pickers render, not just the runtime.
    expect(models.map((m) => `${m.provider}:${m.id}`)).toEqual(["custom:local-model"]);
  });

  it("reads the global endpoints for the global runtime", async () => {
    await buildGlobalModelRuntime();

    expect(db.prisma.providerApiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: null } }),
    );
    expect(modelsStore.createModelsStore).toHaveBeenCalledWith({ kind: "global" });
  });

  describe("Saale's OpenAI-compatible endpoint", () => {
    it("registers every endpoint the scope has, under its own provider id", async () => {
      stubEndpointRows([
        {
          id: "key-1",
          provider: "custom-llama-cpp",
          label: "llama.cpp",
          baseUrl: "http://llama:8080/v1",
        },
        { id: "key-2", provider: "custom-vllm", label: "vLLM", baseUrl: "http://vllm:8000/v1" },
      ]);
      stubModelListing(["local-model"]);
      const runtime = stubRuntime();

      const { models } = await buildModelRuntime("user-1");

      // Each keeps its own base URL and name, so a model reference says which
      // server it came from and both stay pickable side by side.
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom-llama-cpp",
        expect.objectContaining({ name: "llama.cpp", baseUrl: "http://llama:8080/v1" }),
      );
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom-vllm",
        expect.objectContaining({ name: "vLLM", baseUrl: "http://vllm:8000/v1" }),
      );
      expect(models.map((m) => `${m.provider}:${m.id}`)).toEqual([
        "custom-llama-cpp:local-model",
        "custom-vllm:local-model",
      ]);
    });

    // Endpoints list independently of each other, so one slow server must not
    // hold up the rest.
    it("lists every endpoint's models together", async () => {
      stubEndpointRows([
        { id: "key-1", provider: "custom-slow", label: "Slow", baseUrl: "http://slow:8080/v1" },
        { id: "key-2", provider: "custom-fast", label: "Fast", baseUrl: "http://fast:8000/v1" },
      ]);

      // The slow endpoint's listing waits for the fast one to start. Listed one
      // after the other, the fast listing never starts and the wait runs out.
      let releaseSlow: (() => void) | undefined;
      const fastListingStarted = new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });

      const listing = (ids: string[]) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ data: ids.map((id) => ({ id })) }),
        });

      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) => {
          if (url.startsWith("http://fast")) {
            releaseSlow?.();
            return listing(["fast-model"]);
          }
          return Promise.race([
            fastListingStarted.then(() => listing(["slow-model"])),
            new Promise((resolve) => setTimeout(() => resolve(listing([])), 1_500)),
          ]);
        }),
      );

      const runtime = stubRuntime();
      await buildModelRuntime("user-1");

      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom-slow",
        expect.objectContaining({ models: [expect.objectContaining({ id: "slow-model" })] }),
      );
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom-fast",
        expect.objectContaining({ models: [expect.objectContaining({ id: "fast-model" })] }),
      );
    });

    it("registers the endpoint's models, with the user's limits", async () => {
      stubEndpointRow({ contextWindow: 32_768, maxOutputTokens: 8_192 });
      vi.mocked(crypto.decrypt).mockReturnValue("local-key");
      stubModelListing(["local-model"]);
      const runtime = stubRuntime();

      await buildModelRuntime("user-1");

      // The key goes to the runtime, since Pi has no auth flow for an endpoint
      // it does not know.
      expect(runtime.setRuntimeApiKey).toHaveBeenCalledWith("custom", "local-key");
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom",
        expect.objectContaining({
          baseUrl: "http://localhost:8080/v1",
          models: [
            expect.objectContaining({
              id: "local-model",
              contextWindow: 32_768,
              maxTokens: 8_192,
              reasoning: false,
            }),
          ],
        }),
      );
    });

    // A decision model answers `/v1/systemone`; Pi only calls it as a
    // classifier, and a chat picker must never offer it.
    it("registers a decision model as a classifier, not a chat model", async () => {
      stubEndpointRow({});
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: "qwen3-32b",
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
              },
              {
                id: "kev",
                architecture: { input_modalities: ["text"], output_modalities: ["decisions"] },
              },
            ],
          }),
        }),
      );
      const runtime = stubRuntime();

      const { models } = await buildModelRuntime("user-1");

      const [, config] = vi.mocked(runtime.registerProvider).mock.calls[0]! as [
        string,
        { models: Array<Record<string, unknown>>; classifiers?: Record<string, unknown> },
      ];
      expect(config.models.map((model) => model.id)).toEqual(["qwen3-32b", "kev"]);
      expect(config.models[1]).toEqual(
        expect.objectContaining({
          type: "classifier",
          api: "typesafe-system-one",
          contextWindow: expect.any(Number),
        }),
      );
      // Pi registers built-in classifier APIs itself, so Saale sends no block.
      expect(config.classifiers).toBeUndefined();
      expect(models.map((model) => model.id)).toEqual(["qwen3-32b"]);
    });

    it("keeps an unknown model conservative and a catalog hit verbatim", async () => {
      stubEndpointRow({});
      stubModelListing(["local-model", "claude-sonnet"]);
      const runtime = stubRuntime({
        getModel: vi.fn((provider: string, id: string) =>
          id === "claude-sonnet"
            ? catalogModel({ cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } })
            : undefined,
        ),
      });

      await buildModelRuntime("user-1");

      const definition = vi.mocked(runtime.registerProvider).mock.calls[0]![1] as {
        models: Record<string, unknown>[];
      };
      const unknown = definition.models.find((m) => m.id === "local-model")!;
      // Pi knows nothing about it: claim nothing, and use Pi's default limits.
      expect(unknown).toMatchObject({
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0 },
        contextWindow: 128_000,
        maxTokens: 16_384,
      });

      const known = definition.models.find((m) => m.id === "claude-sonnet")!;
      expect(known).toMatchObject({
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 3, output: 15 },
        contextWindow: 200_000,
      });
    });

    it("applies a per-model limit over the endpoint default and the catalog", async () => {
      // One server, two windows: the endpoint default is 128k, and the model
      // Pi's catalog over-reports at 200k is the one the endpoint serves at 32k.
      stubEndpointRow({
        contextWindow: 131_072,
        maxOutputTokens: 8_192,
        modelCapabilities: { "claude-sonnet": { contextWindow: 32_768 } },
      });
      stubModelListing(["local-model", "claude-sonnet"]);
      const runtime = stubRuntime({
        getModel: vi.fn((provider: string, id: string) =>
          id === "claude-sonnet" ? catalogModel() : undefined,
        ),
      });

      await buildModelRuntime("user-1");

      const definition = vi.mocked(runtime.registerProvider).mock.calls[0]![1] as {
        models: Record<string, unknown>[];
      };
      expect(definition.models.find((m) => m.id === "claude-sonnet")).toMatchObject({
        contextWindow: 32_768,
        maxTokens: 8_192,
      });
      // The model without an override keeps the endpoint's default.
      expect(definition.models.find((m) => m.id === "local-model")).toMatchObject({
        contextWindow: 131_072,
        maxTokens: 8_192,
      });
    });

    it("uses the window and vision the endpoint's own listing states", async () => {
      // What llama-swap serves on /v1/models  verified against a live instance.
      stubEndpointRow({});
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: "qwen3.8-27b",
                owned_by: "llama-swap",
                capabilities: { vision: true },
                context_length: 131_072,
                meta: { n_ctx: 131_072, llamaswap: { type: "model" } },
              },
            ],
          }),
        }),
      );
      const runtime = stubRuntime();

      await buildModelRuntime("user-1");

      const definition = vi.mocked(runtime.registerProvider).mock.calls[0]![1] as {
        models: Record<string, unknown>[];
      };
      expect(definition.models[0]).toMatchObject({
        id: "qwen3.8-27b",
        contextWindow: 131_072,
        // Nobody configured an output cap, so Pi's default applies.
        maxTokens: 16_384,
        input: ["text", "image"],
      });
    });

    it("lets a recorded vision capability overrule the catalog", async () => {
      stubEndpointRow({ modelCapabilities: { "local-model": { vision: true } } });
      stubModelListing(["local-model"]);
      const runtime = stubRuntime();

      await buildModelRuntime("user-1");

      const definition = vi.mocked(runtime.registerProvider).mock.calls[0]![1] as {
        models: Record<string, unknown>[];
      };
      expect(definition.models[0]).toMatchObject({ input: ["text", "image"] });
    });

    it("registers the endpoint even when its listing fails", async () => {
      stubEndpointRow({});
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const runtime = stubRuntime();

      await buildModelRuntime("user-1");

      // No models, but the endpoint itself is registered, so a later import can
      // fill it in.
      expect(runtime.registerProvider).toHaveBeenCalledWith(
        "custom",
        expect.objectContaining({ baseUrl: "http://localhost:8080/v1" }),
      );
      expect(log).toHaveBeenCalled();
      log.mockRestore();
    });

    it("keeps the endpoint usable when its key cannot be decrypted", async () => {
      stubEndpointRow({});
      vi.mocked(crypto.decrypt).mockImplementation(() => {
        throw new Error("bad key");
      });
      stubModelListing(["local-model"]);
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const runtime = stubRuntime();

      const { models } = await buildModelRuntime("user-1");

      // A local server needs no key  dropping the whole endpoint over one bad
      // ciphertext would take its models away.
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("Failed to decrypt"),
        expect.anything(),
      );
      expect(runtime.setRuntimeApiKey).not.toHaveBeenCalled();
      expect(runtime.registerProvider).toHaveBeenCalled();
      expect(models).toBeDefined();
      log.mockRestore();
    });

    it("does nothing when no endpoint is configured", async () => {
      const runtime = stubRuntime();

      await buildModelRuntime("user-1");

      expect(runtime.registerProvider).not.toHaveBeenCalled();
      expect(runtime.setRuntimeApiKey).not.toHaveBeenCalled();
    });
  });
});
