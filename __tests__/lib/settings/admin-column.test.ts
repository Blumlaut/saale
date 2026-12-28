import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  prisma: { adminSettings: { findUnique } },
}));

import { readAdminColumn } from "@/lib/settings/admin-column";

beforeEach(() => {
  findUnique.mockReset();
});

describe("readAdminColumn", () => {
  it("reads the column it was asked for from the instance row", async () => {
    findUnique.mockResolvedValue({ signupsEnabled: false });

    expect(await readAdminColumn("signupsEnabled", true)).toBe(false);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "global" },
      select: { signupsEnabled: true },
    });
  });

  it("keeps a stored zero rather than the fallback", async () => {
    findUnique.mockResolvedValue({ archivedRetentionDays: 0 });

    expect(await readAdminColumn("archivedRetentionDays", 30)).toBe(0);
  });

  it("returns the caller's default when no admin has saved the instance", async () => {
    findUnique.mockResolvedValue(null);

    expect(await readAdminColumn("signupsEnabled", true)).toBe(true);
    expect(await readAdminColumn("requireTwoFactor", false)).toBe(false);
    expect(await readAdminColumn("archivedRetentionDays", 0)).toBe(0);
  });
});
