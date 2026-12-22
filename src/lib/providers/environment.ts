/**
 * Providers the process environment configures, without a database row.
 *
 * Pi still honours `ANTHROPIC_API_KEY` and its siblings, so disconnecting a
 * stored credential or sweeping dangling references must not treat a provider
 * the environment supplies as gone. The check runs a runtime with an empty
 * credential store and no host files: only the environment can configure one
 * of its providers.
 */

import type { CredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { disposeModelRuntime } from "@/lib/pi/dispose-model-runtime";

const NO_CREDENTIALS: CredentialStore = {
  async read() {
    return undefined;
  },
  async list() {
    return [];
  },
  async modify(_providerId, fn) {
    return fn(undefined);
  },
  async delete() {},
};

/** Provider ids Pi reports configured from the environment. */
export async function environmentConfiguredProviders(): Promise<Set<string>> {
  const runtime = await ModelRuntime.create({
    credentials: NO_CREDENTIALS,
    modelsPath: null,
    allowModelNetwork: false,
  });
  try {
    const configured = new Set<string>();
    for (const provider of runtime.getProviders()) {
      if (runtime.getProviderAuthStatus(provider.id).configured) configured.add(provider.id);
    }
    return configured;
  } finally {
    await disposeModelRuntime(runtime);
  }
}
