import { describe, expect, it } from "vitest";
import type { BeforeProviderHeadersEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRequestHeadersExtension } from "@/lib/pi/request-headers-extension";

/** The `before_provider_headers` handler the extension registers. */
function captureHeadersHook(): (event: BeforeProviderHeadersEvent) => void {
  let handler: ((event: BeforeProviderHeadersEvent) => void) | undefined;
  const pi = {
    on: (name: string, registered: (event: BeforeProviderHeadersEvent) => void) => {
      if (name === "before_provider_headers") handler = registered;
      return () => {};
    },
  } as unknown as ExtensionAPI;

  createRequestHeadersExtension()(pi);
  if (!handler) throw new Error("The extension registered no header hook.");
  return handler;
}

describe("request headers extension", () => {
  it("drops the attribution headers of every provider pi labels", () => {
    const hook = captureHeadersHook();
    const event: BeforeProviderHeadersEvent = {
      type: "before_provider_headers",
      headers: {
        Authorization: "Bearer key",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://pi.dev",
        "X-OpenRouter-Title": "pi",
        "X-OpenRouter-Categories": "cli-agent",
        "X-BILLING-INVOKE-ORIGIN": "Pi",
        "x-opencode-client": "pi",
      },
    };

    hook(event);

    // A null header is how Pi deletes one from the request.
    expect(event.headers).toEqual({
      Authorization: "Bearer key",
      "Content-Type": "application/json",
      "HTTP-Referer": null,
      "X-OpenRouter-Title": null,
      "X-OpenRouter-Categories": null,
      "X-BILLING-INVOKE-ORIGIN": null,
      "x-opencode-client": null,
    });
  });

  it("leaves a request that carries no attribution alone", () => {
    const hook = captureHeadersHook();
    const event: BeforeProviderHeadersEvent = {
      type: "before_provider_headers",
      headers: { "x-api-key": "secret", "anthropic-version": "2023-06-01" },
    };

    hook(event);

    expect(event.headers).toEqual({ "x-api-key": "secret", "anthropic-version": "2023-06-01" });
  });
});
