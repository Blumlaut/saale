/**
 * The name a dispatched agent goes by.
 *
 * Two agents of the same role are told apart by what they are working on, which
 * the chat already says, and by a name this gives them: short enough to appear
 * in a row, readable in a sentence, and stable for the life of the chat so the
 * model can name the agent it is asking about.
 *
 * Derived from the chat's id, so every reader gets the same name without a
 * column, and a child from before this existed has one too.
 */

/** The trait half of a name. */
const ADJECTIVES = [
  "Amber",
  "Bold",
  "Brisk",
  "Bright",
  "Calm",
  "Clever",
  "Copper",
  "Curious",
  "Dutiful",
  "Gentle",
  "Humble",
  "Keen",
  "Loyal",
  "Nimble",
  "Patient",
  "Quiet",
  "Restless",
  "Sharp",
  "Silent",
  "Steady",
  "Swift",
  "Tireless",
  "Wandering",
  "Lucky",
] as const;

/** The animal half of a name. */
const CREATURES = [
  "Badger",
  "Beaver",
  "Bison",
  "Falcon",
  "Finch",
  "Fox",
  "Hare",
  "Heron",
  "Ibis",
  "Kestrel",
  "Lynx",
  "Magpie",
  "Marmot",
  "Moose",
  "Osprey",
  "Otter",
  "Puffin",
  "Raven",
  "Salamander",
  "Tapir",
  "Vole",
  "Walrus",
  "Wolverine",
  "Yak",
] as const;

/** FNV-1a: small, stable across runtimes, and hard enough to fall into a pattern. */
function hashOf(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** The name a chat's agent goes by, e.g. `Brisk Otter`. */
export function subagentNameFor(sessionId: string): string {
  const hash = hashOf(sessionId);
  const adjective = ADJECTIVES[hash % ADJECTIVES.length]!;
  const creature = CREATURES[Math.floor(hash / ADJECTIVES.length) % CREATURES.length]!;
  return `${adjective} ${creature}`;
}
