/**
 * What a session inherits from the workspace it works in: the project's
 * AGENTS.md files and its skills, both in Pi's own conventions.
 *
 * Pi resolves these against a working directory. Here that directory lives
 * inside a tenant's workspace, which sits below the app's own host directories,
 * so everything Pi finds is filtered back to the workspace before it reaches a
 * prompt.
 */

import path from "node:path";
import { CONFIG_DIR_NAME, loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import { isWithinRoot } from "@/lib/files/paths";
import { userWorkspacePath } from "@/lib/sandbox/workspace";
import { existingBuiltinSkillsDir, isBuiltinSkillPath } from "@/lib/skills/builtin";
import { GLOBAL_SKILLS_DIR, isDirectory } from "@/lib/skills/shared";

export interface SessionWorkspace {
  /** Absolute directory the session works in: a worktree, or the workspace root. */
  cwd: string;
  /** Absolute root of the user's workspace, which is as far as they own. */
  root: string;
}

export interface ProjectContextFile {
  path: string;
  content: string;
}

/** The workspace a session runs in, by the directory it works in. */
export function sessionWorkspace(userId: string, cwd: string): SessionWorkspace {
  return { cwd, root: userWorkspacePath(userId) };
}

/** Whether a file Pi discovered sits inside the workspace the session owns. */
export function isInWorkspace(workspace: SessionWorkspace, filePath: string): boolean {
  return isWithinRoot(workspace.root, filePath);
}

/**
 * The project instructions that apply to `cwd`, outermost directory first.
 *
 * Pi's own discovery: `AGENTS.override.md` wins over `AGENTS.md` in the same
 * directory, `CLAUDE.md` is the fallback, and a worktree whose file shadows the
 * main checkout's is loaded once.
 */
export function projectContextFiles(workspace: SessionWorkspace): ProjectContextFile[] {
  return loadProjectContextFiles({ cwd: workspace.cwd, agentDir: workspace.root }).filter((file) =>
    isInWorkspace(workspace, file.path),
  );
}

/**
 * The project's skills directory, when it has one.
 *
 * Pi loads whatever paths it is given, so the directory is named rather than
 * read here: `SKILL.md` discovery, frontmatter and the prompt section all stay
 * Pi's.
 */
export async function projectSkillPaths(workspace: SessionWorkspace): Promise<string[]> {
  const dir = path.join(workspace.cwd, CONFIG_DIR_NAME, "skills");
  return (await isDirectory(dir)) ? [dir] : [];
}

/**
 * Every skill directory a session reads: the project's own, then the ones the
 * user installed for all of their chats, then the app's own.
 *
 * The user's skills sit in the workspace root, which a coder chat does not work
 * in, so Pi would not find them by walking up from the worktree. Naming both
 * directories keeps a chat and every project of it on the same list. The order
 * decides a name collision: the first directory to declare it supplies it, so a
 * project or an installed skill stands in front of a shipped one.
 */
export async function sessionSkillPaths(workspace: SessionWorkspace): Promise<string[]> {
  const installed = path.join(workspace.root, GLOBAL_SKILLS_DIR);
  const builtin = await existingBuiltinSkillsDir();
  return [
    ...(await projectSkillPaths(workspace)),
    ...((await isDirectory(installed)) ? [installed] : []),
    ...(builtin ? [builtin] : []),
  ];
}

/**
 * Whether a skill Pi discovered is one this session may offer: a skill inside
 * the workspace, or one the app ships.
 */
export function isSessionSkillPath(workspace: SessionWorkspace, filePath: string): boolean {
  return isInWorkspace(workspace, filePath) || isBuiltinSkillPath(filePath);
}
