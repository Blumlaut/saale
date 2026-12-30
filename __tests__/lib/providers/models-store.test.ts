import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ModelsStoreEntry } from "@earendil-works/pi-ai";

const { store, redisGet, redisSet, redisDel, ownedRows } = vi.hoisted(() => {
  const store = new Map<string, string>();
  /** `<userId>:<provider>` rows a user keeps a credential of their own for. */
  const ownedRows = new Set<string>();
  return {
    store,
    ownedRows,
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

vi.mock("@/lib/db", () => ({
  prisma: {
    providerApiKey: {
      findFirst: vi.fn(async ({ where }: { where: { userId: string; provider: string } }) =>
        ownedRows.has(`${where.userId}:${where.provider}`) ? { id: "row-1" } : null,
      ),
    },
  },
}));

import { createModelsStore, deleteOwnCatalog } from "@/lib/providers/models-store";

const entry = { models: [] } as unknown as ModelsStoreEntry;

describe("createModelsStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.clear();
    ownedRows.clear();
  });

  it("keeps OpenRouter's personalised catalog per owner", async () => {
    ownedRows.add("user-1:openrouter").add("user-2:openrouter");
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
    ownedRows.add("user-1:llama.cpp").add("user-2:llama.cpp");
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

  // A user without a server of their own talks to the admin's router, and
  // reads the models the admin's refresh listed.
  it("shares the admin's catalog with a user who inherits its credential", async () => {
    const admin = createModelsStore({ kind: "global" });
    const user = createModelsStore({ kind: "user", userId: "user-1" });

    await admin.write("llama.cpp", entry);

    expect(redisSet).toHaveBeenCalledWith(
      "pi-models-store:llama.cpp:global",
      expect.any(String),
      "EX",
      expect.any(Number),
    );
    await expect(user.read("llama.cpp")).resolves.toEqual(entry);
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

  it("drops the catalog it reads when Pi drops a provider's", async () => {
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    await user.write("anthropic", entry);

    await user.delete("anthropic");

    expect(redisDel).toHaveBeenCalledWith("pi-models-store:anthropic");
    await expect(user.read("anthropic")).resolves.toBeUndefined();
  });

  it("deletes the key for its own scope", async () => {
    ownedRows.add("user-1:openrouter");
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    await user.write("openrouter", entry);

    await user.delete("openrouter");

    expect(redisDel).toHaveBeenCalledWith("pi-models-store:openrouter:user:user-1");
    await expect(user.read("openrouter")).resolves.toBeUndefined();
  });

  // Disconnecting a credential drops the row before the catalog, so the scope
  // resolves to the admin's catalog by then.
  it("drops only its own copy when disconnecting", async () => {
    ownedRows.add("user-1:llama.cpp");
    const admin = createModelsStore({ kind: "global" });
    const user = createModelsStore({ kind: "user", userId: "user-1" });
    await admin.write("llama.cpp", entry);
    await user.write("llama.cpp", entry);

    ownedRows.delete("user-1:llama.cpp");
    await deleteOwnCatalog({ kind: "user", userId: "user-1" }, "llama.cpp");

    expect(store.has("pi-models-store:llama.cpp:user:user-1")).toBe(false);
    expect(store.has("pi-models-store:llama.cpp:global")).toBe(true);
    await expect(user.read("llama.cpp")).resolves.toEqual(entry);
  });
});
