import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ModelsStoreEntry } from "@earendil-works/pi-ai";

const { store, redisGet, redisSet, redisDel } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    redisGet: vi.fn(async (key: string) => store.get(key) ?? null),
    redisSet: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    }),
    redisDel: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  };
});

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({ get: redisGet, set: redisSet, del: redisDel }),
}));

import { createModelsStore } from "@/lib/providers/models-store";

const entry = { models: [] } as unknown as ModelsStoreEntry;

describe("createModelsStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
  });

  it("keeps OpenRouter's personalised catalog per owner", async () => {
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    const other = createModelsStore({ kind: "user", userId: "user-2" });
    const global = createModelsStore({ kind: "global" });

    await user.write("openrouter", entry);
    expect(redisSet).toHaveBeenCalledWith(
      "pi-models-store:openrouter:user:user-1",
      expect.any(String),
      "EX",
      expect.any(Number),
    );
    await expect(user.read("openrouter")).resolves.toEqual(entry);
    await expect(other.read("openrouter")).resolves.toBeUndefined();

    await global.write("openrouter", entry);
    expect(redisSet).toHaveBeenCalledWith(
      "pi-models-store:openrouter:global",
      expect.any(String),
      "EX",
      expect.any(Number),
    );
  });

  it("keeps llama.cpp's catalog per owner, since each server runs its own models", async () => {
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    const other = createModelsStore({ kind: "user", userId: "user-2" });

    await user.write("llama.cpp", entry);
    expect(redisSet).toHaveBeenCalledWith(
      "pi-models-store:llama.cpp:user:user-1",
      expect.any(String),
      "EX",
      expect.any(Number),
    );
    await expect(other.read("llama.cpp")).resolves.toBeUndefined();
  });

  it("shares every other provider's catalog across scopes", async () => {
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    const other = createModelsStore({ kind: "user", userId: "user-2" });

    await user.write("anthropic", entry);
    expect(redisSet).toHaveBeenCalledWith(
      "pi-models-store:anthropic",
      expect.any(String),
      "EX",
      expect.any(Number),
    );
    await expect(other.read("anthropic")).resolves.toEqual(entry);
  });

  it("deletes the key for its own scope", async () => {
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    await user.write("openrouter", entry);

    await user.delete("openrouter");

    expect(redisDel).toHaveBeenCalledWith("pi-models-store:openrouter:user:user-1");
    await expect(user.read("openrouter")).resolves.toBeUndefined();
  });
});
