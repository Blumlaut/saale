import { describe, expect, it } from "vitest";
import { newId, SHORT_ID_LENGTH } from "@/lib/ids";

describe("newId", () => {
  it("makes short ids in the url-safe alphabet", () => {
    const id = newId();
    expect(id).toHaveLength(SHORT_ID_LENGTH);
    expect(id).toMatch(/^[0-9A-Za-z]+$/);
  });

  it("does not repeat across many draws", () => {
    const ids = new Set(Array.from({ length: 5000 }, () => newId()));
    expect(ids.size).toBe(5000);
  });
});
