/**
 * Pi's llama.cpp provider, in every model runtime Saale builds.
 *
 * llama.cpp is the one provider Pi ships as a built-in extension rather than a
 * built-in provider, so `ModelRuntime.create()` never registers it. The CLI
 * picks it up when the extension loads; Saale builds its runtimes directly and
 * loads no built-in extensions, so the provider was missing from the catalog
 * and sign-in could not reach it. Registering Pi's own provider here gives
 * Saale the same flow as `/login llama.cpp`: a server URL and an optional key,
 * stored through the credential store, with the router's model list, thinking
 * levels and decision models read from `/models` and `/props`.
 *
 * The provider's catalog is restored from the models store without network
 * access, so a runtime build only waits on the local server when the admin's
 * model list asks for a live refresh. Otherwise the background catalog refresh
 * covers it like every other provider.
 */

import {
  createLlamaProvider,
  LLAMA_PROVIDER_ID,
} from "@earendil-works/pi-coding-agent/extensions/llama/provider";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** The provider id a llama.cpp server's models are listed under. */
export const LLAMA_CPP_PROVIDER_ID = LLAMA_PROVIDER_ID;

/** How long a catalog refresh waits for the server to list its models. */
const REFRESH_TIMEOUT_MS = 20_000;

/**
 * How often a model's capabilities are re-read after a turn saw it text-only.
 * The first request against an unloaded model loads it on llama-swap, so the
 * next refresh can report its real vision and context capabilities.
 */
const POST_LOAD_REFRESH_COOLDOWN_MS = 10 * 60_000;

/** Last post-load refresh per model in this process. */
const postLoadRefreshAt = new Map<string, number>();

/**
 * Register Pi's llama.cpp provider on a fresh runtime and restore its last
 * known catalog from the models store.
 */
export async function registerLlamaProvider(modelRuntime: ModelRuntime): Promise<void> {
  modelRuntime.registerNativeProvider(createLlamaProvider().provider);
  try {
    const result = await modelRuntime.refresh({
      providers: [LLAMA_CPP_PROVIDER_ID],
      allowNetwork: false,
    });
    for (const [providerId, error] of result.errors) {
      console.error(`Failed to restore the llama.cpp catalog for ${providerId}:`, error);
    }
  } catch (err) {
    console.error("Failed to restore the llama.cpp catalog:", err);
  }
}

/**
 * Ask the configured llama.cpp server what it serves.
 *
 * The background refresh throttles and answers from the cache it is replacing,
 * so sign-in and the admin's model list ask the server directly. A dead server
 * keeps the restored catalog and logs the failure. The caller has nothing to
 * undo.
 */
export async function refreshLlamaProvider(
  modelRuntime: ModelRuntime,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  try {
    const result = await modelRuntime.refresh({
      providers: [LLAMA_CPP_PROVIDER_ID],
      allowNetwork: true,
      force: true,
      signal: AbortSignal.timeout(options.timeoutMs ?? REFRESH_TIMEOUT_MS),
    });
    if (result.aborted) {
      console.error("The llama.cpp catalog refresh was aborted before it finished.");
    }
    for (const [providerId, error] of result.errors) {
      console.error(`Failed to refresh the llama.cpp catalog for ${providerId}:`, error);
    }
  } catch (err) {
    console.error("Failed to refresh the llama.cpp catalog:", err);
  }
}

/**
 * Refresh llama.cpp capabilities after a turn used a model the cached catalog
 * lists as text-only.
 *
 * A stale catalog entry came from a snapshot taken while llama-swap had the
 * model unloaded, so the listing lacked its architecture. By the time the turn
 * completes the model is loaded, and a forced refresh records the real caps.
 * Detached callers need not await it: failures are logged and never thrown.
 */
export function refreshLlamaCapsAfterLoad(
  modelRuntime: ModelRuntime,
  model: { provider: string; id: string; input: readonly string[] } | undefined,
): Promise<void> {
  if (!model || model.provider !== LLAMA_CPP_PROVIDER_ID || model.input.includes("image")) {
    return Promise.resolve();
  }
  const now = Date.now();
  const last = postLoadRefreshAt.get(model.id) ?? 0;
  if (now - last < POST_LOAD_REFRESH_COOLDOWN_MS) return Promise.resolve();

  postLoadRefreshAt.set(model.id, now);
  return refreshLlamaProvider(modelRuntime);
}
