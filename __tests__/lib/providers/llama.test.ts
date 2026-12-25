import { describe, expect, it, vi } from "vitest";

import {
  createLlamaProvider,
  LLAMA_PROVIDER_ID,
} from "@earendil-works/pi-coding-agent/extensions/llama/provider";
import { providerCatalog } from "@/lib/providers/catalog";
import {
  LLAMA_CPP_PROVIDER_ID,
  refreshLlamaCapsAfterLoad,
  refreshLlamaProvider,
  registerLlamaProvider,
} from "@/lib/providers/llama";

/** A runtime stand-in that records what registration asks it to do. */
function stubRuntime() {
  return {
    registerNativeProvider: vi.fn(),
    refresh: vi.fn().mockResolvedValue({ errors: new Map() }),
  };
}

describe("registerLlamaProvider", () => {
  it("registers Pi's llama.cpp provider and restores its catalog offline", async () => {
    const runtime = stubRuntime();

    await registerLlamaProvider(runtime as never);

    expect(runtime.registerNativeProvider).toHaveBeenCalledTimes(1);
    const provider = runtime.registerNativeProvider.mock.calls[0]![0] as { id: string };
    expect(provider.id).toBe("llama.cpp");
    expect(runtime.refresh).toHaveBeenCalledWith({
      providers: ["llama.cpp"],
      allowNetwork: false,
    });
  });

  it("asks the server for models after sign-in", async () => {
    const runtime = stubRuntime();

    await refreshLlamaProvider(runtime as never);

    expect(runtime.refresh).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: ["llama.cpp"],
        allowNetwork: true,
        force: true,
      }),
    );
  });
});

describe("providerCatalog", () => {
  function catalogRuntime(providers: unknown[]) {
    return {
      getProviders: () => providers,
      getProviderAuthStatus: () => ({ configured: false }),
    };
  }

  it("lists llama.cpp before its server has answered", () => {
    const entries = providerCatalog(
      catalogRuntime([
        {
          id: LLAMA_PROVIDER_ID,
          name: "llama.cpp",
          baseUrl: "http://127.0.0.1:9931/v1",
          auth: { apiKey: { name: "llama.cpp server" } },
          getModels: () => [],
        },
      ]) as never,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "llama.cpp",
      name: "llama.cpp",
      modelCount: 0,
      methods: [{ type: "api_key", label: "llama.cpp server", subscription: false }],
    });
  });

  it("shows the configured llama.cpp server URL rather than the provider default", () => {
    const entries = providerCatalog(
      catalogRuntime([
        {
          id: LLAMA_PROVIDER_ID,
          name: "llama.cpp",
          baseUrl: "http://127.0.0.1:9931/v1",
          auth: { apiKey: { name: "llama.cpp server" } },
          getModels: () => [{ id: "Qwen3-32B", baseUrl: "https://llama.example.com/v1" }],
        },
      ]) as never,
    );

    expect(entries[0]).toMatchObject({ baseUrl: "https://llama.example.com/v1" });
  });

  it("lists a decision-model-only provider with no chat models", () => {
    const entries = providerCatalog(
      catalogRuntime([
        {
          id: "typesafe",
          name: "TypeSafe",
          baseUrl: "https://api.typesafe.example",
          auth: { apiKey: { name: "TypeSafe API key" } },
          getModels: () => [],
        },
      ]) as never,
    );

    expect(entries.map((entry) => entry.id)).toEqual(["typesafe"]);
  });

  it("leaves a provider with no models and no auth method out", () => {
    const entries = providerCatalog(
      catalogRuntime([{ id: "faux", name: "Faux", auth: {}, getModels: () => [] }]) as never,
    );

    expect(entries).toEqual([]);
  });
});

describe("Pi's llama.cpp provider against a router", () => {
  it("discovers chat and decision models, with thinking from /props", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "Qwen3-32B",
                status: { value: "loaded" },
                meta: { n_ctx: 32_768 },
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
              },
              {
                id: "kev",
                status: { value: "loaded" },
                architecture: { output_modalities: ["decisions"] },
              },
            ],
          }),
        };
      }
      if (url.includes("/props")) {
        return {
          ok: true,
          json: async () => ({
            chat_template_caps: { reasoning_effort_levels: ["low", "medium", "high"] },
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { provider } = createLlamaProvider();
    const published: unknown[] = [];
    await provider.refreshModels?.({
      credential: { type: "api_key", env: { LLAMA_BASE_URL: "http://127.0.0.1:9931" } },
      allowNetwork: true,
      signal: new AbortController().signal,
      publish: async (publication: { persist?: unknown; update?: () => void }) => {
        published.push(publication.persist);
        publication.update?.();
        return true;
      },
    } as never);

    const chat = provider.getModels();
    expect(chat.map((model) => model.id)).toEqual(["Qwen3-32B"]);
    expect(chat[0]).toMatchObject({
      provider: "llama.cpp",
      baseUrl: "http://127.0.0.1:9931/v1",
      reasoning: true,
      contextWindow: 32_768,
      thinkingLevelMap: expect.objectContaining({ low: "low", medium: "medium", high: "high" }),
    });

    const classifiers = (provider.getAllModels?.() ?? [])
      .filter((model) => "type" in model && model.type === "classifier")
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(classifiers).toMatchObject([
      { id: "Qwen3-32B", api: "llama-cpp-classify" },
      { id: "kev", api: "typesafe-system-one" },
    ]);
    expect(published).toHaveLength(1);
  });
});

describe("Pi's llama.cpp provider and unloaded models", () => {
  // `props` is what the router's global /props answers, or "throw" when it
  // answers nothing at all, as a swapping proxy such as llama-swap does.
  // `perModel` is what a per-model /props answers: "levels" reports effort
  // levels, "throw" fails as a router does for an unloaded model.
  async function refreshWith(
    props: { models_autoload?: boolean } | "throw",
    perModel: "levels" | "throw" | "empty" = "empty",
    unloadedExtra: Record<string, unknown> = {},
  ) {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "loaded-one",
                status: { value: "loaded" },
                architecture: { output_modalities: ["text"] },
              },
              {
                id: "unloaded-one",
                status: { value: "unloaded" },
                architecture: { output_modalities: ["text"] },
                ...unloadedExtra,
              },
            ],
          }),
        };
      }
      if (url.includes("/props")) {
        if (url.includes("model=")) {
          if (perModel === "throw" && url.includes("model=unloaded-one")) {
            throw new Error("model is not loaded");
          }
          if (perModel === "levels") {
            return {
              ok: true,
              json: async () => ({
                chat_template_caps: { reasoning_effort_levels: ["low", "medium", "high"] },
              }),
            };
          }
          return { ok: true, json: async () => ({}) };
        }
        // Only the global call fails; a per-model call is answered.
        if (props === "throw") {
          throw new Error("no model in context");
        }
        return { ok: true, json: async () => props };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { provider } = createLlamaProvider();
    await provider.refreshModels?.({
      credential: { type: "api_key", env: { LLAMA_BASE_URL: "http://127.0.0.1:9931" } },
      allowNetwork: true,
      signal: new AbortController().signal,
      publish: async (publication: { update?: () => void }) => {
        publication.update?.();
        return true;
      },
    } as never);
    return provider.getModels();
  }
  const idsOf = (models: Awaited<ReturnType<typeof refreshWith>>) =>
    models.map((model) => model.id);

  it("lists unloaded models when the router autoloads", async () => {
    await expect(idsOf(await refreshWith({ models_autoload: true }))).toEqual([
      "loaded-one",
      "unloaded-one",
    ]);
  });

  it("hides unloaded models when the router does not autoload", async () => {
    await expect(idsOf(await refreshWith({ models_autoload: false }))).toEqual(["loaded-one"]);
  });

  // llama-swap answers no global /props and loads on demand, so its unloaded
  // models stay selectable. Only an explicit `false` hides them.
  it("lists unloaded models when /props says nothing about autoload", async () => {
    await expect(idsOf(await refreshWith({}))).toEqual(["loaded-one", "unloaded-one"]);
  });

  it("lists unloaded models when /props answers nothing at all", async () => {
    await expect(idsOf(await refreshWith("throw"))).toEqual(["loaded-one", "unloaded-one"]);
  });

  it("shows thinking for an unloaded model that answers per-model /props", async () => {
    const models = await refreshWith({ models_autoload: true }, "levels");

    expect(models.find((model) => model.id === "unloaded-one")).toMatchObject({
      reasoning: true,
      thinkingLevelMap: expect.objectContaining({ low: "low", medium: "medium", high: "high" }),
    });
  });

  // llama-swap reports a model's discovered reasoning levels on the listing
  // once it has loaded, even while unloaded and /props answers nothing.
  it("shows thinking for an unloaded model whose listing reports reasoning", async () => {
    const models = await refreshWith({ models_autoload: true }, "throw", {
      reasoning: { supported_efforts: ["low", "medium", "high", "xhigh"] },
      capabilities: { thinking: { supported: true } },
    });

    expect(models.find((model) => model.id === "unloaded-one")).toMatchObject({
      reasoning: true,
      thinkingLevelMap: expect.objectContaining({
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: "xhigh",
        minimal: null,
        max: null,
      }),
    });
  });

  // A router answers no template for a model it has not loaded. The model
  // still lists, and only without thinking support it never reported.
  it("keeps an unloaded model when per-model /props fails", async () => {
    const models = await refreshWith({ models_autoload: true }, "throw");

    expect(models.find((model) => model.id === "unloaded-one")).toMatchObject({
      reasoning: false,
    });
  });
});

describe("llama.cpp capability refresh", () => {
  const storedModel = (overrides: Record<string, unknown> = {}) => ({
    id: "qwen4-35b-a3b",
    name: "qwen4-35b-a3b",
    api: "openai-completions",
    provider: "llama.cpp",
    baseUrl: "http://127.0.0.1:9931/v1",
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 262144,
    maxTokens: 262144,
    ...overrides,
  });

  async function refreshWithStored(options: {
    stored: unknown[];
    listing: unknown[];
    props?: (modelId: string) => unknown;
  }) {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/models")) {
        return { ok: true, json: async () => ({ data: options.listing }) };
      }
      if (url.includes("/props")) {
        if (!url.includes("model=")) {
          return { ok: true, json: async () => ({ models_autoload: true }) };
        }
        const modelId = decodeURIComponent(url.split("model=")[1]!.split("&")[0]!);
        if (!options.props) throw new Error("model is not loaded");
        return { ok: true, json: async () => options.props!(modelId) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { provider } = createLlamaProvider();
    await provider.refreshModels?.({
      credential: { type: "api_key", env: { LLAMA_BASE_URL: "http://127.0.0.1:9931" } },
      allowNetwork: true,
      signal: new AbortController().signal,
      stored: { models: options.stored },
      publish: async (publication: { update?: () => void }) => {
        publication.update?.();
        return true;
      },
    } as never);
    return provider.getModels();
  }

  it("keeps stored vision, context and thinking when the listing discloses nothing", async () => {
    const models = await refreshWithStored({
      stored: [storedModel()],
      // An unloaded llama-swap model omits architecture and meta entirely.
      listing: [{ id: "qwen4-35b-a3b", status: { value: "unloaded" } }],
    });

    expect(models[0]).toMatchObject({
      input: ["text", "image"],
      contextWindow: 262144,
      reasoning: true,
    });
  });

  it("downgrades input when a loaded model's listing discloses text only", async () => {
    const models = await refreshWithStored({
      stored: [storedModel()],
      listing: [
        {
          id: "qwen4-35b-a3b",
          status: { value: "loaded" },
          meta: { n_ctx: 32_768 },
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
        },
      ],
      props: () => ({ chat_template: "{{ messages }}" }),
    });

    expect(models[0]).toMatchObject({
      input: ["text"],
      contextWindow: 32_768,
      reasoning: false,
    });
  });

  it("replaces a stored fallback context with the listing's disclosed context", async () => {
    const models = await refreshWithStored({
      stored: [
        storedModel({
          input: ["text"],
          contextWindow: 128000,
          maxTokens: 128000,
          reasoning: false,
        }),
      ],
      listing: [
        {
          id: "qwen4-35b-a3b",
          status: { value: "unloaded" },
          context_length: 262144,
        },
      ],
    });

    expect(models[0]).toMatchObject({ contextWindow: 262144, maxTokens: 262144 });
  });

  it("refreshes a text-only llama.cpp model once per cooldown", async () => {
    const runtime = stubRuntime();
    const model = { provider: "llama.cpp", id: "cooling-model", input: ["text"] };
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

    await refreshLlamaCapsAfterLoad(runtime as never, model);
    await refreshLlamaCapsAfterLoad(runtime as never, model);
    expect(runtime.refresh).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + 10 * 60_000);
    await refreshLlamaCapsAfterLoad(runtime as never, model);
    expect(runtime.refresh).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it("skips vision models and other providers", async () => {
    const runtime = stubRuntime();

    await refreshLlamaCapsAfterLoad(runtime as never, {
      provider: "llama.cpp",
      id: "vision-model",
      input: ["text", "image"],
    });
    await refreshLlamaCapsAfterLoad(runtime as never, {
      provider: "openai",
      id: "text-model",
      input: ["text"],
    });

    expect(runtime.refresh).not.toHaveBeenCalled();
  });
});

describe("LLAMA_CPP_PROVIDER_ID", () => {
  it("is Pi's provider id", () => {
    expect(LLAMA_CPP_PROVIDER_ID).toBe("llama.cpp");
  });
});
