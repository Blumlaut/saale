import { describe, expect, it } from "vitest";

import { definedFields } from "@/lib/calendar/update-fields";

describe("definedFields", () => {
  it("keeps defined fields, including null and false", () => {
    expect(
      definedFields({ name: "Work", enabled: false, color: null, ignored: "x" }, [
        "name",
        "enabled",
        "color",
      ]),
    ).toEqual({ name: "Work", enabled: false, color: null });
  });

  it("drops fields the body leaves undefined", () => {
    expect(definedFields({ name: undefined }, ["name", "enabled"])).toEqual({});
  });
});
