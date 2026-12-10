/**
 * Reading a codemode script: which tools it reaches.
 *
 * A script calls tools through `tools`, keyed by the tool's codemode identifier
 * (`mail_send`, `mcp__docs__search`), by a namespace and a member
 * (`tools.mcp__docs.search()`, which Pi resolves to `mcp__docs__search`), or,
 * when the name is not a valid identifier, by the raw name (`tools["my-tool"]`).
 * All three forms are read here.
 *
 * The source is the only record of a script's tool use. the calls it makes are
 * not assistant message content, so they are gone on reload. which is why the
 * transcript card and the approval gate read the same source through this same
 * module.
 *
 * This is a lexical read, not a parse: a name the source merely mentions (in a
 * string, in a comment, assigned to a variable and called later) counts as
 * reached. That is deliberate. the only way to be wrong is to cover a call that
 * never happens.
 */

import { toCodemodeIdentifier } from "@earendil-works/pi-codemode/declarations";

/**
 * One name the script reads off `tools`: `.<key>` or `["<key>"]`, with the
 * whitespace JavaScript allows around the dot and the brackets.
 */
const ACCESS_SEGMENT = /\.\s*([A-Za-z_$][\w$]*)|\[\s*["']([^"']+)["']\s*\]/g;

/** A chain of names read off `tools`, as one string: `.mcp__docs["lookup"]`. */
const TOOL_REFERENCE = /\btools((?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[\s*["'][^"']+["']\s*\])+)/g;

/**
 * Reaching a tool the source does not name: a computed key on `tools` or on one
 * of its namespaces, or a lookup in the catalog. Either one means the keys read
 * above are not the whole story.
 */
const DYNAMIC_REFERENCE =
  /\btools(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[\s*["'][^"']+["']\s*\])*\s*\[(?!\s*["'][^"']*["']\s*\])|\b(?:ALL_TOOLS|searchTools)\b/;

export interface ScriptToolReferences {
  /**
   * Keys the script indexes `tools` with, in first-use order and without
   * duplicates. A key is an identifier, a namespace and member joined the way
   * Pi joins them (`mcp__docs__search`), or a raw tool name. only the registry
   * knows which tool any of them means (see the codemode approval gate).
   */
  keys: string[];
  /** The script can reach tools its source does not name. */
  dynamic: boolean;
}

/** The tools a codemode script reaches. */
export function readScriptToolReferences(code: string): ScriptToolReferences {
  const keys: string[] = [];
  const seen = new Set<string>();
  const add = (key: string) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };

  for (const match of code.matchAll(TOOL_REFERENCE)) {
    // `tools.a.b()` names the tool Pi joins to `a__b`; the namespace on the way
    // is not callable, so only the whole chain is a key.
    const names = [...(match[1] ?? "").matchAll(ACCESS_SEGMENT)].map(
      (segment) => segment[1] ?? segment[2] ?? "",
    );
    add(names.join("__"));
  }

  return { keys, dynamic: DYNAMIC_REFERENCE.test(code) };
}

/**
 * A key as a script may spell it: lowercase and without punctuation, so
 * `Mail_Send`, `mail-send` and `mail_send` are one key. Pi calls the one tool a
 * name differs from only in case and punctuation, and models write names the way
 * other harnesses spell them.
 */
function looseName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Tool names the script's keys name.
 *
 * A key is the tool's codemode identifier (`mail_send`, `mcp__docs__search`),
 * its raw name (`tools["my-tool"]`), or a spelling that differs only in case and
 * punctuation (`tools.Mail_Send`), and one string can be all of them. `my-tool`
 * becomes the identifier `my_tool`, which another tool may already be called
 * so a key resolves to every name it could mean. Covering a name the script
 * never calls costs nothing; missing one it does call is what puts a call the
 * user already approved back in front of them.
 *
 * Shared by every caller that has to decide what a script reaches: the chat
 * approval gate and the transcript card. They must agree. a script the gate
 * reads one way and the card reads another is exactly the disagreement this
 * module exists to make impossible.
 */
export function resolveReferencedTools(
  keys: readonly string[],
  callable: readonly string[],
): string[] {
  const namesByKey = new Map<string, string[]>();
  for (const name of callable) {
    for (const key of new Set([name, toCodemodeIdentifier(name), looseName(name)])) {
      const names = namesByKey.get(key);
      if (!names) namesByKey.set(key, [name]);
      else if (!names.includes(name)) names.push(name);
    }
  }

  const resolved = new Set<string>();
  for (const key of keys) {
    for (const spelling of new Set([key, looseName(key)])) {
      for (const name of namesByKey.get(spelling) ?? []) resolved.add(name);
    }
  }
  return [...resolved];
}
