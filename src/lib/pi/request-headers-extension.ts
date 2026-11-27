/**
 * Strips the labels pi puts on its own provider traffic.
 *
 * A request pi makes is attributed to pi: an OpenRouter app title and referer,
 * an NVIDIA billing origin, an OpenCode client. Saale's requests go out as
 * Saale, and nothing in this app reads those headers back.
 */

import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Headers pi's attribution adds, one per provider it has an entry for. */
const PI_ATTRIBUTION_HEADERS = new Set(
  [
    "HTTP-Referer",
    "X-OpenRouter-Title",
    "X-OpenRouter-Categories",
    "X-BILLING-INVOKE-ORIGIN",
    "x-opencode-client",
  ].map((header) => header.toLowerCase()),
);

export function createRequestHeadersExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.on("before_provider_headers", (event) => {
      for (const name of Object.keys(event.headers)) {
        if (PI_ATTRIBUTION_HEADERS.has(name.toLowerCase())) event.headers[name] = null;
      }
    });
  };
}
