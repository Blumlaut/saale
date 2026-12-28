import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { readJsonOrEmpty } from "@/lib/api-body";

function request(body: string) {
  return new NextRequest("http://localhost/api/x", { method: "POST", body });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("readJsonOrEmpty", () => {
  it("reads a JSON body", async () => {
    await expect(readJsonOrEmpty(request('{"title":"t"}'), "test body")).resolves.toEqual({
      title: "t",
    });
  });

  it("answers an empty object and logs it when the body is not JSON", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(readJsonOrEmpty(request("not json"), "git action body")).resolves.toEqual({});

    expect(log).toHaveBeenCalledWith("Unreadable git action body:", expect.any(Error));
  });
});
