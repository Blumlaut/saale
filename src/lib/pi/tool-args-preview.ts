/**
 * A bounded preview of tool arguments while the model is still writing them.
 *
 * Pi re-sends the growing arguments object on every delta, and `tool_start`
 * carries the final arguments when execution begins. Publishing the whole object
 * would repeat a long file body or command at its own size, so the pending card
 * gets a clipped prefix that stops changing once the budget is spent.
 */

/** Serialized characters of argument content kept for the pending preview. */
export const TOOL_ARGS_PREVIEW_CHARS = 2_000;

interface Budget {
  remaining: number;
}

interface Clipped {
  value: unknown;
}

const OMIT = Symbol("omit");

type ClipResult = Clipped | typeof OMIT;

export function previewToolArgs(
  args: Record<string, unknown>,
  maxChars: number = TOOL_ARGS_PREVIEW_CHARS,
): Record<string, unknown> {
  const clipped = clipRecord(args, { remaining: maxChars });
  return clipped === OMIT ? {} : (clipped.value as Record<string, unknown>);
}

function clipRecord(value: Record<string, unknown>, budget: Budget): ClipResult {
  // Reserve the opening and closing braces together so the closing one stays.
  if (!take(budget, 2)) return OMIT;
  const out: Record<string, unknown> = {};
  let first = true;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
    const serializedKey = JSON.stringify(key);
    const headerCost = (first ? 0 : 1) + serializedKey.length + 1;
    if (!take(budget, headerCost)) break;
    const before = budget.remaining;
    const clipped = clipValue(item, budget);
    if (clipped === OMIT) {
      budget.remaining = before + headerCost;
      break;
    }
    out[key] = clipped.value;
    first = false;
  }
  return { value: out };
}

function clipArray(value: unknown[], budget: Budget): ClipResult {
  // Reserve the opening and closing brackets together so the closing one stays.
  if (!take(budget, 2)) return OMIT;
  const out: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    if (index > 0 && !take(budget, 1)) break;
    const before = budget.remaining;
    const clipped = clipValue(value[index], budget);
    if (clipped === OMIT) {
      budget.remaining = before + (index > 0 ? 1 : 0);
      break;
    }
    out.push(clipped.value);
  }
  return { value: out };
}

function clipValue(value: unknown, budget: Budget): ClipResult {
  if (typeof value === "string") return clipString(value, budget);
  if (Array.isArray(value)) return clipArray(value, budget);
  if (value !== null && typeof value === "object") {
    return clipRecord(value as Record<string, unknown>, budget);
  }
  const serialized = JSON.stringify(value) ?? "null";
  if (!take(budget, serialized.length)) return OMIT;
  return { value: JSON.parse(serialized) };
}

function clipString(value: string, budget: Budget): ClipResult {
  // Reserve the quotes JSON adds around the value.
  const available = budget.remaining - 2;
  if (available < 0) return OMIT;
  if (value.length === 0) {
    budget.remaining -= 2;
    return { value };
  }
  if (available === 0) return OMIT;

  let used = 0;
  let index = 0;
  while (index < value.length) {
    const cost = jsonEscapeCost(value.charCodeAt(index));
    if (used + cost > available) break;
    used += cost;
    index++;
  }

  if (index === value.length) {
    budget.remaining -= used + 2;
    return { value };
  }

  let end = index;
  while (end > 0 && used + 1 > available) {
    end--;
    used -= jsonEscapeCost(value.charCodeAt(end));
  }
  budget.remaining -= used + 1 + 2;
  return { value: `${value.slice(0, end)}…` };
}

function take(budget: Budget, chars: number): boolean {
  if (chars > budget.remaining) return false;
  budget.remaining -= chars;
  return true;
}

/** How many serialized characters a UTF-16 code unit takes inside JSON quotes. */
function jsonEscapeCost(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2;
  if (code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) return 2;
  if (code < 0x20) return 6;
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return 1;
}
