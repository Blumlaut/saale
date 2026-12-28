/**
 * A registry's own lookup.
 *
 * Ids reach these from stored layouts and URLs, so a miss is a bug in the
 * caller rather than a value to handle.
 */

/** The entry an id names; an unknown id throws with the registry's name in it. */
export function registryEntry<T>(map: ReadonlyMap<string, T>, id: string, registry: string): T {
  const entry = map.get(id);
  if (!entry) throw new Error(`Unknown ${registry}: ${id}`);
  return entry;
}
