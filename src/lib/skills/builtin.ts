/**
 * Skills Saale ships with, offered in every chat.
 *
 * They live beside the app on the server, so a tenant reads them and never
 * changes them: the model loads one by reading the path Pi prints in its
 * prompt, which is why the sandbox grants reads from this directory alone.
 */

import path from "node:path";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import { isWithinRoot } from "@/lib/files/paths";
import { isDirectory, type SkillView } from "./shared";

/** Where a deployment keeps the shipped skills, when it is not the app's own directory. */
export const BUILTIN_SKILLS_ENV = "SAALE_SKILLS_DIR";

/** The shipped skill that carries the chart and diagram grammars. */
export const VISUALS_SKILL = "visuals";

/** The directory of the app's own skills, beside the app. */
const BUILTIN_SKILLS_DIR = "skills";

/** Absolute directory of the skills the app ships. */
export function builtinSkillsDir(): string {
  const configured = process.env[BUILTIN_SKILLS_ENV]?.trim();
  if (configured) return path.resolve(configured);
  return path.join(process.cwd(), BUILTIN_SKILLS_DIR);
}

/**
 * The directory when the app ships skills, and `null` when it does not: a
 * build without them is a deployment choice, not a failure.
 */
export async function existingBuiltinSkillsDir(): Promise<string | null> {
  const dir = builtinSkillsDir();
  return (await isDirectory(dir)) ? dir : null;
}

/**
 * The shipped skills, in the same shape as the user's own.
 *
 * Read through Pi's loader so the list matches the prompt: a file Pi would skip
 * for a missing description is left out here too, and the reason reaches the
 * log rather than the page.
 */
export async function listBuiltinSkills(): Promise<SkillView[]> {
  const dir = await existingBuiltinSkillsDir();
  if (!dir) return [];

  const { skills, diagnostics } = loadSkills({
    cwd: dir,
    agentDir: dir,
    skillPaths: [dir],
    includeDefaults: false,
  });
  for (const diagnostic of diagnostics) {
    const where = diagnostic.path ? ` (${diagnostic.path})` : "";
    console.warn(`Built-in skill not loaded: ${diagnostic.message}${where}`);
  }
  return skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    path: skill.filePath,
    builtin: true,
  }));
}

/** Whether a path is inside the directory the app ships its skills in. */
export function isBuiltinSkillPath(candidate: string): boolean {
  return isWithinRoot(builtinSkillsDir(), candidate);
}

/** Whether a name belongs to a shipped skill, which an install may not take. */
export async function isBuiltinSkillName(name: string): Promise<boolean> {
  return (await listBuiltinSkills()).some((skill) => skill.name === name);
}
