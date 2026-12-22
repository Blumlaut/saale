import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    providerApiKey: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    adminSettings: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/crypto", () => ({ decrypt: vi.fn(), encrypt: vi.fn() }));

vi.mock("@/lib/redis", () => import("../../helpers/in-memory-redis"));

import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { registerDiscoveredModels } from "@/lib/pi/models";

/**
 * A decision model on an endpoint is registered as Pi's classifier model type.
 * Pi 1.11 serves the built-in classifier APIs itself, so the provider needs no
 * implementation of its own.
 */

const PROVIDER = "custom-probe";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a decision model from an OpenAI-compatible endpoint", () => {
  it("is listed as a classifier and served by Pi's built-in implementation", async () => {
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
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
    });

    try {
      const chatIds = await registerDiscoveredModels(runtime, {
        provider: PROVIDER,
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "probe",
        limits: { contextWindow: null, maxOutputTokens: null },
      });

      expect(chatIds).toEqual(["qwen3-32b"]);
      expect(runtime.getModelOfType("classifier", PROVIDER, "kev")).toMatchObject({
        type: "classifier",
        api: "typesafe-system-one",
      });
      expect(runtime.getProvider(PROVIDER)?.classify).toBeTypeOf("function");
      expect(runtime.getModels(PROVIDER).map((model) => model.id)).toEqual(["qwen3-32b"]);
    } finally {
      await runtime.dispose();
    }
  });
});
