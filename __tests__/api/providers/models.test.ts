import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// Mock dependencies
vi.mock("@/lib/auth", () => ({
  requireSession: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: {
      findUnique: vi.fn(),
    },
    adminSettings: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/pi/models", () => ({
  buildModelRuntime: vi.fn(),
}));

vi.mock("@/lib/pi/model-slots", () => ({
  MODEL_SLOTS: {
    decision: { id: "decision", type: "classifier" },
    image: { id: "image", type: "image" },
  },
  listSlotModels: vi.fn(),
}));

vi.mock("@/lib/providers/endpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/providers/endpoint")>()),
  readEndpointRows: vi.fn(),
}));

vi.mock("@/lib/cowork/access", () => ({
  resolveChatAccess: vi.fn(),
  resolveProjectAccess: vi.fn(),
}));

import * as auth from "@/lib/auth";
import * as db from "@/lib/db";
import * as models from "@/lib/pi/models";
import * as slots from "@/lib/pi/model-slots";
import * as endpoint from "@/lib/providers/endpoint";
import * as cowork from "@/lib/cowork/access";
import { GET } from "@/app/api/providers/models/route";

describe("GET /api/providers/models", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoint.readEndpointRows).mockResolvedValue([]);
    vi.mocked(slots.listSlotModels).mockResolvedValue({});
  });

  /* ── Auth ── */

  it("returns 401 when not authenticated", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const request = new NextRequest("http://localhost/api/providers/models");
    const response = await GET(request);

    expect(response.status).toBe(401);
  });

  /* ── Model listing ── */

  it("returns models grouped by provider", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn().mockImplementation((id: string) => ({
        id,
        name: id === "anthropic" ? "Anthropic" : "OpenAI",
      })),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet-4",
          name: "Claude Sonnet 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: true,
        },
        {
          provider: "anthropic",
          id: "claude-opus-4",
          name: "Claude Opus 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: true,
        },
        {
          provider: "openai",
          id: "gpt-4o",
          name: "GPT-4o",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
      ],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const request = new NextRequest("http://localhost/api/providers/models");
    const response = await GET(request);

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.providers).toHaveLength(2);
    expect(body.providers[0]).toMatchObject({
      id: "anthropic",
      name: "Anthropic",
      modelCount: 2,
    });
    expect(body.providers[1]).toMatchObject({
      id: "openai",
      name: "OpenAI",
      modelCount: 1,
    });
    expect(body.totalModels).toBe(3);
    expect(body.models.anthropic).toHaveLength(2);
    expect(body.models.openai).toHaveLength(1);

    // Pickers badge image support with this; without it a vision model looked
    // the same as one that drops every image.
    expect(body.models.anthropic[0]).toMatchObject({ vision: true });
    expect(body.models.openai[0]).toMatchObject({ vision: false });
    // Catalog-backed providers are Pi's to describe, so nothing is editable here.
    expect(body.providers[0]).toMatchObject({ modelsConfigurable: false });
  });

  it("marks the providers whose models Saale defines as configurable", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });
    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: {
        getProvider: vi.fn().mockReturnValue({ id: "custom", name: "OpenAI-compatible" }),
      } as never,
      models: [
        {
          provider: "custom",
          id: "Qwen3-VL-8B",
          name: "Qwen3-VL-8B",
          reasoning: false,
          contextWindow: 32_768,
          vision: true,
        },
      ],
    });
    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const response = await GET(new NextRequest("http://localhost/api/providers/models"));
    const body = await response.json();

    expect(body.providers[0]).toMatchObject({ id: "custom", modelsConfigurable: true });
    expect(body.models.custom[0]).toMatchObject({ vision: true, contextWindow: 32_768 });
  });

  it("reports a per-model limit override alongside the resolved value", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });
    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: {
        getProvider: vi.fn().mockReturnValue({ id: "custom", name: "OpenAI-compatible" }),
      } as never,
      models: [
        {
          provider: "custom",
          id: "big",
          name: "big",
          reasoning: false,
          contextWindow: 131_072,
          maxOutputTokens: 8_192,
          vision: false,
        },
        {
          provider: "custom",
          id: "small",
          name: "small",
          reasoning: false,
          contextWindow: 4_096,
          maxOutputTokens: 4_096,
          vision: false,
        },
      ],
    });
    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);
    vi.mocked(endpoint.readEndpointRows).mockResolvedValue([
      {
        id: "key-1",
        userId: "user-1",
        provider: "custom",
        label: "",
        baseUrl: "http://localhost:8080/v1",
        encryptedKey: "enc()",
        contextWindow: 131_072,
        maxOutputTokens: 8_192,
        modelCapabilities: { small: { contextWindow: 4_096 } },
      },
    ]);

    const body = await (await GET(new NextRequest("http://localhost/api/providers/models"))).json();

    // Only the model the user edited carries an override, and the endpoint's
    // defaults are there for whatever a model leaves alone.
    expect(body.models.custom[0]).toMatchObject({ id: "big", contextWindow: 131_072 });
    expect(body.models.custom[0].overrides).toBeUndefined();
    expect(body.models.custom[1]).toMatchObject({
      id: "small",
      contextWindow: 4_096,
      overrides: { contextWindow: 4_096 },
    });
    expect(body.endpointLimits).toEqual({
      custom: { contextWindow: 131_072, maxOutputTokens: 8_192 },
    });
  });

  it("excludes disabled models by default", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn().mockImplementation((id: string) => ({
        id,
        name: id,
      })),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet-4",
          name: "Claude Sonnet 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
        {
          provider: "anthropic",
          id: "claude-opus-4",
          name: "Claude Opus 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
        {
          provider: "openai",
          id: "gpt-4o",
          name: "GPT-4o",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
      ],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue({
      disabledModels: ["anthropic:claude-opus-4"],
    } as never);

    const request = new NextRequest("http://localhost/api/providers/models");
    const response = await GET(request);

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.totalModels).toBe(2);
    expect(body.models.anthropic).toHaveLength(1);
    expect(body.models.anthropic[0].id).toBe("claude-sonnet-4");
    expect(body.disabledModels).toEqual(["anthropic:claude-opus-4"]);
  });

  it("includes disabled models when ?includeDisabled=true", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn().mockImplementation((id: string) => ({
        id,
        name: id,
      })),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet-4",
          name: "Claude Sonnet 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
        {
          provider: "anthropic",
          id: "claude-opus-4",
          name: "Claude Opus 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
      ],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue({
      disabledModels: ["anthropic:claude-opus-4"],
    } as never);

    const request = new NextRequest("http://localhost/api/providers/models?includeDisabled=true");
    const response = await GET(request);

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.totalModels).toBe(2);
    expect(body.models.anthropic).toHaveLength(2);
  });

  it("returns empty list when no models available", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn(),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const request = new NextRequest("http://localhost/api/providers/models");
    const response = await GET(request);

    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.providers).toEqual([]);
    expect(body.models).toEqual({});
    expect(body.totalModels).toBe(0);
    expect(body.disabledModels).toEqual([]);
  });

  it("uses provider name from runtime, falls back to provider id", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn().mockImplementation((id: string) => {
        if (id === "anthropic") return { id, name: "Anthropic" };
        return undefined; // unknown provider
      }),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-1" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [
        {
          provider: "anthropic",
          id: "claude-sonnet-4",
          name: "Claude Sonnet 4",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
        {
          provider: "local-server",
          id: "custom-model",
          name: "Custom Model",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
      ],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const request = new NextRequest("http://localhost/api/providers/models");
    const response = await GET(request);

    expect(response.status).toBe(200);
    const body = await response.json();

    const anthropicProvider = body.providers.find((p: { id: string }) => p.id === "anthropic");
    expect(anthropicProvider.name).toBe("Anthropic");

    const customProvider = body.providers.find((p: { id: string }) => p.id === "local-server");
    expect(customProvider.name).toBe("local-server"); // fallback to id
  });

  it("calls buildModelRuntime with user ID", async () => {
    const mockModelRuntime = {
      getProvider: vi.fn(),
    };

    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "user-specific-789" },
    });

    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: mockModelRuntime as never,
      models: [],
    });

    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const request = new NextRequest("http://localhost/api/providers/models");
    await GET(request);

    expect(models.buildModelRuntime).toHaveBeenCalledWith("user-specific-789");
  });

  /* ── Shared project scopes ── */

  it("lists the project owner's models for a shared chat", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "member-1" },
    });
    vi.mocked(cowork.resolveChatAccess).mockResolvedValue({
      session: { id: "chat-1", userId: "owner-1", projectId: "project-1" },
      ownerId: "owner-1",
      viewerId: "member-1",
      projectId: "project-1",
      isOwner: false,
      canManage: false,
    } as never);
    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: {
        getProvider: vi.fn().mockReturnValue({ id: "anthropic", name: "Anthropic" }),
      } as never,
      models: [
        {
          provider: "anthropic",
          id: "owner-model",
          name: "Owner model",
          reasoning: false,
          contextWindow: 200_000,
          vision: false,
        },
      ],
    });
    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const response = await GET(
      new NextRequest("http://localhost/api/providers/models?sessionId=chat-1"),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(cowork.resolveChatAccess).toHaveBeenCalledWith("member-1", "chat-1");
    expect(models.buildModelRuntime).toHaveBeenCalledWith("owner-1");
    expect(endpoint.readEndpointRows).toHaveBeenCalledWith({ kind: "user", userId: "owner-1" });
    expect(db.prisma.appSettings.findUnique).toHaveBeenCalledWith({
      where: { userId: "owner-1" },
      select: { disabledModels: true },
    });
    expect(body.models.anthropic).toEqual([
      expect.objectContaining({ id: "owner-model", name: "Owner model" }),
    ]);
  });

  it("answers 404 for a chat the viewer cannot open", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "member-1" },
    });
    vi.mocked(cowork.resolveChatAccess).mockResolvedValue(null);

    const response = await GET(
      new NextRequest("http://localhost/api/providers/models?sessionId=someone-elses"),
    );

    expect(response.status).toBe(404);
    expect(models.buildModelRuntime).not.toHaveBeenCalled();
  });

  it("lists the project owner's models for a shared project", async () => {
    vi.mocked(auth.requireSession).mockResolvedValue({
      ok: true,
      user: { id: "member-1" },
    });
    vi.mocked(cowork.resolveProjectAccess).mockResolvedValue({
      project: { id: "project-1", userId: "owner-1" },
      ownerId: "owner-1",
      isOwner: false,
    } as never);
    vi.mocked(models.buildModelRuntime).mockResolvedValue({
      modelRuntime: { getProvider: vi.fn().mockReturnValue(undefined) } as never,
      models: [],
    });
    vi.mocked(db.prisma.appSettings.findUnique).mockResolvedValue(null);

    const response = await GET(
      new NextRequest("http://localhost/api/providers/models?projectId=project-1"),
    );

    expect(response.status).toBe(200);
    expect(cowork.resolveProjectAccess).toHaveBeenCalledWith("member-1", "project-1");
    expect(models.buildModelRuntime).toHaveBeenCalledWith("owner-1");
  });
});
