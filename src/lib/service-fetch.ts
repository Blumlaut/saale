/**
 * JSON reads from the services a deployment runs beside the app.
 *
 * SearXNG and the transcription server each answer a JSON endpoint, and their
 * admin screens show what they answer. A status the service refused with is
 * what those screens have to say, so it is thrown as it came back.
 */

/** Fetch `url` as JSON after `timeoutMs`, throwing on a non-2xx. */
export async function fetchServiceJson<T>(url: string, timeoutMs: number): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}
