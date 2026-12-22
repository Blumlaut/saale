import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/**
 * Retires a runtime after its session. Disposal aborts catalog refreshes and
 * waits for in-flight credential writes; a failure is logged so teardown goes on.
 */
export async function disposeModelRuntime(modelRuntime: ModelRuntime): Promise<void> {
  try {
    await modelRuntime.dispose();
  } catch (err) {
    console.error("Failed to dispose a model runtime:", err);
  }
}
