import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: { findUnique: vi.fn() },
    adminSettings: { findUnique: vi.fn() },
    providerApiKey: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/pi/models", () => ({ buildModelRuntime: vi.fn() }));

import { prisma } from "@/lib/db";
import * as models from "@/lib/pi/models";
import { resolveImageCapabilities, resolveImageModel } from "@/lib/pi/image-model";

/** One image model, as Pi's image list hands it back. */
function imageModel(overrides: Record<string, unknown> = {}) {
  return {
    // The custom endpoint speaks the OpenAI images API, so it renders at pixels.
    api: "openai-images",
    type: "image",
    provider: "custom",
    id: "qwen-image-2.1-turbo",
    name: "qwen-image-2.1-turbo",
    input: ["text", "image"],
    ...overrides,
  };
}

/** One endpoint row, as the runtime reads it. */
function endpointRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    userId: null,
    provider: "custom",
    label: "",
    baseUrl: "http://localhost:8080/v1",
    encryptedKey: "enc()",
    contextWindow: null,
    maxOutputTokens: null,
    modelCapabilities: null,
    ...overrides,
  };
}

/** The runtime a user scope builds, with the models it can see. */
function stubRuntime(available: unknown[]) {
  const runtime = { getModelOfType: vi.fn().mockReturnValue(available[0]) };
  vi.mocked(models.buildModelRuntime).mockResolvedValue({
    modelRuntime: runtime,
    models: [],
  } as never);
  return runtime;
}

describe("resolveImageModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.adminSettings.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.providerApiKey.findMany).mockResolvedValue([]);
  });

  // The account that never opened Settings → Models has to inherit whatever the
  // instance chose, otherwise an image tool exists for the admin and nobody else.
  it("follows the instance's model for an account that picked none", async () => {
    vi.mocked(prisma.adminSettings.findUnique).mockResolvedValue({
      imageModel: "custom:qwen-image-2.1-turbo",
    } as never);

    expect(await resolveImageModel("user-1")).toEqual({
      provider: "custom",
      id: "qwen-image-2.1-turbo",
    });
  });

  it("prefers the account's own pick over the instance's", async () => {
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
      imageModel: "custom-venice:flux",
    } as never);
    vi.mocked(prisma.adminSettings.findUnique).mockResolvedValue({
      imageModel: "custom:qwen-image-2.1-turbo",
    } as never);

    expect(await resolveImageModel("user-1")).toEqual({ provider: "custom-venice", id: "flux" });
  });

  it("has no model when neither side picked one", async () => {
    expect(await resolveImageModel("user-1")).toBeNull();
  });
});

describe("resolveImageCapabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
      imageModel: "custom:qwen-image-2.1-turbo",
    } as never);
    vi.mocked(prisma.providerApiKey.findMany).mockResolvedValue([]);
  });

  it("offers editing to a model that takes a picture", async () => {
    stubRuntime([imageModel()]);

    expect(await resolveImageCapabilities("user-1")).toEqual({
      generate: true,
      edit: true,
      sizes: ["1024x1024"],
      aspectRatios: [],
    });
  });

  it("offers only generation to a model that renders from a prompt alone", async () => {
    stubRuntime([imageModel({ input: ["text"] })]);

    expect(await resolveImageCapabilities("user-1")).toEqual({
      generate: true,
      edit: false,
      sizes: ["1024x1024"],
      aspectRatios: [],
    });
  });

  // The resolutions describe what the endpoint renders, so they are recorded on
  // the model and apply to every account that uses it.
  it("renders at the resolutions the admin recorded for the model", async () => {
    stubRuntime([imageModel()]);
    vi.mocked(prisma.providerApiKey.findMany).mockResolvedValue([
      endpointRow({
        modelCapabilities: {
          "qwen-image-2.1-turbo": { image: true, imageSizes: ["2048x2048", "1536x1024"] },
        },
      }),
    ] as never);

    const capabilities = await resolveImageCapabilities("user-1");

    expect(capabilities.sizes).toEqual(["2048x2048", "1536x1024"]);
  });

  it("skips a recorded resolution the endpoints cannot render", async () => {
    stubRuntime([imageModel()]);
    vi.mocked(prisma.providerApiKey.findMany).mockResolvedValue([
      endpointRow({
        modelCapabilities: { "qwen-image-2.1-turbo": { imageSizes: ["9000x9000", "512x512"] } },
      }),
    ] as never);

    expect((await resolveImageCapabilities("user-1")).sizes).toEqual(["512x512"]);
  });

  // A hosted model takes a tier and a frame; pixel dimensions it refuses.
  it("offers a hosted model its tiers and frames", async () => {
    stubRuntime([
      imageModel({ api: "openrouter-images", provider: "openrouter", id: "flux-3-image" }),
    ]);
    vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
      imageModel: "openrouter:flux-3-image",
    } as never);

    expect(await resolveImageCapabilities("user-1")).toEqual({
      generate: true,
      edit: true,
      sizes: ["1K", "2K", "4K"],
      aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16"],
    });
  });

  // A pick whose model the account's providers no longer serve (a deleted
  // endpoint, a renamed model) leaves the tool out rather than failing the build.
  it("reports nothing for a pick Pi has no such model for", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubRuntime([undefined]);

    expect(await resolveImageCapabilities("user-1")).toEqual({
      generate: false,
      edit: false,
      sizes: ["1024x1024"],
      aspectRatios: [],
    });
  });

  it("keeps an image model out of reach that Pi reports as another type", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubRuntime([imageModel({ type: "chat" })]);

    expect(await resolveImageCapabilities("user-1")).toEqual({
      generate: false,
      edit: false,
      sizes: ["1024x1024"],
      aspectRatios: [],
    });
  });
});
