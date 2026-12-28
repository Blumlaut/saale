import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import { parseChatBatchBody } from "@/lib/chat/batch";

const schema = z.object({ ids: z.array(z.string().min(1)).min(1) });
const wording = { log: "Chat batch: body is not JSON:", invalidBody: "Expected ids" };

function request(body?: string) {
  return new NextRequest("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body }),
  });
}

describe("parseChatBatchBody", () => {
  it("returns the validated body", async () => {
    const result = await parseChatBatchBody(request('{"ids":["chat-1"]}'), schema, wording);

    expect(result).toEqual({ ok: true, data: { ids: ["chat-1"] } });
  });

  it("answers 400 with the route's wording for an invalid body", async () => {
    const result = await parseChatBatchBody(request('{"ids":[]}'), schema, wording);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({ error: "Expected ids" });
  });

  it("answers 400 and logs when the body is not JSON", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await parseChatBatchBody(request("not json"), schema, wording);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(400);
    await expect(result.response.json()).resolves.toEqual({ error: "Invalid JSON body" });
    expect(errorSpy).toHaveBeenCalledWith("Chat batch: body is not JSON:", expect.any(Error));
    errorSpy.mockRestore();
  });
});
