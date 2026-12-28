import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getRoleAccess: vi.fn(),
}));

vi.mock("@/lib/permissions/check", () => ({
  getRoleAccess: mocks.getRoleAccess,
}));

import { roleGrantRefusal, ungrantableGrant } from "@/lib/admin/roles";
import type { RolePermissions } from "@/lib/permissions/roles";

const caller: RolePermissions = {
  admin: ["access", "users"],
  user: ["list", "get"],
  session: [],
};

describe("ungrantableGrant", () => {
  it("returns null for grants the caller holds", () => {
    expect(ungrantableGrant(caller, { admin: ["users"], user: ["list"], session: [] })).toBeNull();
  });

  it("names the first grant the caller does not hold", () => {
    expect(ungrantableGrant(caller, { admin: ["users", "roles"], user: [], session: [] })).toBe(
      "admin:roles",
    );
    expect(ungrantableGrant(caller, { admin: [], user: [], session: ["revoke"] })).toBe(
      "session:revoke",
    );
  });
});

describe("roleGrantRefusal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the caller's live role and allows a covered grant", async () => {
    mocks.getRoleAccess.mockResolvedValue({ permissions: caller });

    const refusal = await roleGrantRefusal("actor-1", {
      admin: ["access"],
      user: [],
      session: [],
    });

    expect(refusal).toBeNull();
    expect(mocks.getRoleAccess).toHaveBeenCalledWith("actor-1");
  });

  it("answers 403 naming the grant the caller lacks", async () => {
    mocks.getRoleAccess.mockResolvedValue({ permissions: caller });

    const refusal = await roleGrantRefusal("actor-1", {
      admin: ["access", "roles"],
      user: [],
      session: [],
    });

    expect(refusal?.status).toBe(403);
    await expect(refusal?.json()).resolves.toEqual({
      error: "Your role does not hold admin:roles, so it cannot grant it",
    });
  });
});
