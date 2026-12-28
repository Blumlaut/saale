import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMachine = vi.hoisted(() => vi.fn());
const mockFindNote = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  prisma: {
    infraMachine: { findFirst: mockFindMachine },
    infraNote: { findFirst: mockFindNote },
  },
}));

import { findOwnedNote, findUserMachine, ownsMachine, toInfraMachine } from "@/lib/infra/queries";

const CREATED = new Date("2025-01-01T00:00:00.000Z");
const UPDATED = new Date("2025-01-02T03:04:05.000Z");

beforeEach(() => {
  vi.resetAllMocks();
});

describe("toInfraMachine", () => {
  it("shapes a summary row as the API returns it", () => {
    const machine = {
      id: "m1",
      name: "box",
      host: "10.0.0.5",
      port: 2222,
      username: "root",
      authMethod: "key",
      createdAt: CREATED,
      updatedAt: UPDATED,
      _count: { notes: 3 },
    };

    expect(toInfraMachine(machine)).toEqual({
      id: "m1",
      name: "box",
      host: "10.0.0.5",
      port: 2222,
      username: "root",
      authMethod: "key",
      noteCount: 3,
      createdAt: CREATED.toISOString(),
      updatedAt: UPDATED.toISOString(),
    });
  });

  it("leaves the stored credentials out of the answer", () => {
    const machine = {
      id: "m1",
      name: "box",
      host: "10.0.0.5",
      port: 22,
      username: "root",
      authMethod: "password",
      createdAt: CREATED,
      updatedAt: UPDATED,
      _count: { notes: 0 },
      encryptedKey: "secret-key",
      encryptedPass: "secret-password",
    };

    expect(Object.keys(toInfraMachine(machine))).not.toContain("encryptedPass");
  });
});

describe("machine lookups", () => {
  it("scopes the full row a write needs to its owner", async () => {
    await findUserMachine("m1", "u1");

    expect(mockFindMachine).toHaveBeenCalledWith({ where: { id: "m1", userId: "u1" } });
  });

  it("scopes an existence check to its owner and reads only the id", async () => {
    mockFindMachine.mockResolvedValue({ id: "m1" });

    await expect(ownsMachine("m1", "u1")).resolves.toEqual({ id: "m1" });
    expect(mockFindMachine).toHaveBeenCalledWith({
      where: { id: "m1", userId: "u1" },
      select: { id: true },
    });
  });
});

describe("findOwnedNote", () => {
  it("returns a note on one of the user's machines", async () => {
    const note = { id: "n1", title: "Nginx", machine: { userId: "u1" } };
    mockFindNote.mockResolvedValue(note);

    await expect(findOwnedNote("n1", "m1", "u1")).resolves.toBe(note);
    expect(mockFindNote).toHaveBeenCalledWith({
      where: { id: "n1", machineId: "m1" },
      include: { machine: { select: { userId: true } } },
    });
  });

  it("returns null when another user's machine holds the note id", async () => {
    mockFindNote.mockResolvedValue({ id: "n1", machine: { userId: "someone-else" } });

    await expect(findOwnedNote("n1", "m1", "u1")).resolves.toBeNull();
  });

  it("returns null when the note is not on that machine", async () => {
    mockFindNote.mockResolvedValue(null);

    await expect(findOwnedNote("n1", "m1", "u1")).resolves.toBeNull();
  });
});
