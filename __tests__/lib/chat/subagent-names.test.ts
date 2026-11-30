import { describe, expect, it } from "vitest";

import { subagentNameFor } from "@/lib/chat/subagent-names";

/**
 * The name is the handle a user and the model call an agent by, so it has to be
 * stable for a chat, readable, and different from its neighbours.
 */

describe("subagentNameFor", () => {
  it("names a chat the same way every time", () => {
    expect(subagentNameFor("b1f2c3d4-0000-4000-8000-000000000001")).toBe(
      subagentNameFor("b1f2c3d4-0000-4000-8000-000000000001"),
    );
  });

  it("gives two agents of one chat different names", () => {
    const names = new Set(
      Array.from({ length: 20 }, (_, index) => subagentNameFor(`chat-${index}-child`)),
    );

    // 576 pairings: a handful of collisions over 20 ids is luck, most of them is a bug.
    expect(names.size).toBeGreaterThan(15);
  });

  it("reads as a name, not as an id", () => {
    const name = subagentNameFor("e2e-child-a");

    expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(name).not.toContain("e2e-child");
  });
});
