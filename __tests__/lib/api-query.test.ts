import { describe, expect, it } from "vitest";

import { parsePageWindow } from "@/lib/api-query";

function query(search = "") {
  return new URLSearchParams(search);
}

describe("parsePageWindow", () => {
  it("defaults to the first hundred rows", () => {
    expect(parsePageWindow(query())).toEqual({ limit: 100, offset: 0 });
  });

  it("reads the limit and offset the caller asked for", () => {
    expect(parsePageWindow(query("limit=25&offset=50"))).toEqual({ limit: 25, offset: 50 });
  });

  it("caps the limit at 200", () => {
    expect(parsePageWindow(query("limit=5000"))).toEqual({ limit: 200, offset: 0 });
  });
});
