import { randomBytes } from "node:crypto";

/**
 * Short ids for rows an agent reads back and types again.
 *
 * A cuid is 25 characters and a UUID is 36. At 12 base62 characters an id
 * carries about 71 bits, which is far past what a personal instance needs
 * and cuts the token cost of every id in a tool result by more than half.
 *
 * These are row ids, not secrets. Anything that grants access on its own
 * (share tokens, refresh locks, login device ids) keeps its own longer
 * generator.
 */

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Characters in a short id. */
export const SHORT_ID_LENGTH = 12;

/**
 * A fresh short id, drawn from `randomBytes` with rejection sampling so
 * every alphabet character is equally likely.
 */
export function newId(): string {
  let id = "";
  while (id.length < SHORT_ID_LENGTH) {
    const bytes = randomBytes(SHORT_ID_LENGTH * 2);
    for (const byte of bytes) {
      if (id.length >= SHORT_ID_LENGTH) break;
      // 62 * 4 = 248: rejecting the top eight values keeps the draw unbiased.
      if (byte < 248) id += ALPHABET[byte % ALPHABET.length];
    }
  }
  return id;
}
