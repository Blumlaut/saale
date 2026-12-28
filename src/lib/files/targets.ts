/**
 * Which workspace a request is about.
 *
 * The client sends one opaque token: `user` for its own files, `machine:<id>`
 * for a server it connected to, `project:<id>` for the folders of a project
 * shared with another account. This module turns the token into a provider plus
 * the metadata a header needs. Keeping the token opaque means the browser
 * component never learns what it is browsing, which is what makes it reusable.
 */

import { prisma } from "@/lib/db";
import { openSftpSession, remoteHome } from "@/lib/infra/client";
import { PROJECTS_DIR, WORKTREES_DIR } from "@/lib/coder/paths";
import { resolveProjectAccess } from "@/lib/cowork/access";
import {
  projectStagingPath,
  userWorkspacePath,
  workspaceOwner,
  workspaceTmpPath,
} from "@/lib/sandbox/workspace";
import { FileTargetError } from "./errors";
import { createLocalFileProvider } from "./local-provider";
import { requireWithinRoot } from "./paths";
import { createRemoteFileProvider } from "./remote-provider";
import {
  USER_FILE_TARGET,
  machineFileTarget,
  projectFileTarget,
  type ParsedFileTarget,
} from "./target-tokens";
import { FULL_CAPABILITIES, type FileTargetInfo } from "./types";
import type { FileProvider } from "./provider";

/** A resolved workspace: the backend, and what to tell the client about it. */
export interface OpenedFileTarget {
  provider: FileProvider;
  info: FileTargetInfo;
  /** Where chunked uploads stage before they land in the workspace. */
  stagingRoot: string;
  /**
   * Directories the request layer accepts paths under, when that differs from
   * `info.root` (a shared project's folder plus its worktrees and staging).
   */
  allowedRoots?: readonly string[];
  /** The folder a request opens when it names none, when that differs from `info.root`. */
  defaultPath?: string;
}

/**
 * The local provider for a user's workspace, narrowed to `confineTo` when given.
 *
 * The path guard in `paths.ts` is textual, so the narrowing has to live in the
 * provider, where it is checked again after `realpath`.
 */
function localWorkspaceProvider(userId: string, confineTo?: readonly string[]): FileProvider {
  return createLocalFileProvider({
    root: userWorkspacePath(userId),
    owner: workspaceOwner(),
    ...(confineTo ? { confineTo } : {}),
  });
}

/**
 * A user's own workspace.
 *
 * The same directory the agent's tools work in: the workspaces volume is
 * mounted into the app at the path the container sees, so a browse, an upload
 * and a `cat` all address the same file with the same string.
 */
export async function openUserFileTarget(
  userId: string,
  options: { confineTo?: readonly string[] } = {},
): Promise<OpenedFileTarget> {
  const root = userWorkspacePath(userId);
  return {
    provider: localWorkspaceProvider(userId, options.confineTo),
    info: {
      id: USER_FILE_TARGET,
      label: "files",
      root,
      capabilities: FULL_CAPABILITIES,
    },
    stagingRoot: workspaceTmpPath(root),
  };
}

/**
 * The directories a shared project owns inside its owner's workspace: the repo,
 * the worktrees its chats run in, and the upload scratch they stage into.
 */
export function projectRoots(root: string, slug: string): string[] {
  return [
    requireWithinRoot(root, `${root}/${PROJECTS_DIR}/${slug}`),
    requireWithinRoot(root, `${root}/${WORKTREES_DIR}/${slug}`),
    projectStagingPath(root, slug),
  ];
}

/**
 * A project shared with the viewer.
 *
 * A member browses the project's own folders: its repo, its worktrees and its
 * upload scratch. The owner browses the whole workspace as before.
 */
export async function openProjectFileTarget(
  viewerId: string,
  projectId: string,
): Promise<OpenedFileTarget> {
  const access = await resolveProjectAccess(viewerId, projectId);
  if (!access) throw new FileTargetError("That project is not one of yours", 404);

  const root = userWorkspacePath(access.ownerId);
  const roots = projectRoots(root, access.project.slug);
  const stagingRoot = projectStagingPath(root, access.project.slug);
  if (access.isOwner) {
    return {
      provider: localWorkspaceProvider(access.ownerId),
      info: {
        id: projectFileTarget(access.project.id),
        label: access.project.name,
        root,
        capabilities: FULL_CAPABILITIES,
      },
      stagingRoot,
    };
  }
  return {
    provider: localWorkspaceProvider(access.ownerId, roots),
    info: {
      id: projectFileTarget(access.project.id),
      label: access.project.name,
      root,
      capabilities: FULL_CAPABILITIES,
    },
    stagingRoot,
    allowedRoots: roots,
    defaultPath: roots[0]!,
  };
}

/** Where one chat's staged uploads live: the project's scratch, or the owner's. */
export async function chatStagingRoot(ownerId: string, projectId: string | null): Promise<string> {
  const root = userWorkspacePath(ownerId);
  if (!projectId) return workspaceTmpPath(root);
  const project = await prisma.coderProject.findFirst({
    where: { id: projectId, userId: ownerId },
    select: { slug: true },
  });
  return project ? projectStagingPath(root, project.slug) : workspaceTmpPath(root);
}

/**
 * How long a machine's home directory is trusted.
 *
 * The root has to be known before the first listing, and it only changes when
 * the account behind the machine does, so one probe stands for a browser
 * session instead of one per request.
 */
const HOME_TTL_MS = 10 * 60 * 1000;
// Anchored on `globalThis` for the same reason the shells are: Next gives a
// server module a copy per route, and a cache per copy is a probe per route.
const registry = globalThis as unknown as {
  saaleRemoteHomes?: Map<string, { root: string; expires: number }>;
};
const homes = (registry.saaleRemoteHomes ??= new Map<string, { root: string; expires: number }>());

async function homeFor(machineId: string, userId: string, stamp: number): Promise<string> {
  const key = `${userId}:${machineId}:${stamp}`;
  const cached = homes.get(key);
  if (cached && cached.expires > Date.now()) return cached.root;

  let root: string;
  try {
    root = await remoteHome(machineId, userId);
  } catch (err) {
    console.error(`Failed to resolve the home directory of machine ${machineId}:`, err);
    const message = err instanceof Error ? err.message : "The machine did not answer";
    throw new FileTargetError(`Could not connect: ${message}`);
  }

  // The map holds one entry per machine per user; a long-lived process with
  // many users would keep the stale ones, so a full map starts over.
  if (homes.size > 500) homes.clear();
  homes.set(key, { root, expires: Date.now() + HOME_TTL_MS });
  return root;
}

/**
 * One of the user's machines, over SSH.
 *
 * The home directory is the root: an SFTP session lands there, and everything a
 * server is set up to reach sits below it. Ownership is checked here rather
 * than in the route, because a machine id is guessable and its credentials are
 * not.
 */
export async function openMachineFileTarget(
  userId: string,
  machineId: string,
): Promise<OpenedFileTarget> {
  const machine = await prisma.infraMachine.findFirst({
    where: { id: machineId, userId },
    select: { id: true, name: true, updatedAt: true },
  });
  if (!machine) throw new FileTargetError("That machine is not one of yours", 404);

  const root = await homeFor(machine.id, userId, machine.updatedAt.getTime());

  return {
    provider: createRemoteFileProvider({
      root,
      openSession: () => openSftpSession(machine.id, userId),
    }),
    info: {
      id: machineFileTarget(machine.id),
      label: machine.name,
      root,
      capabilities: FULL_CAPABILITIES,
    },
    stagingRoot: workspaceTmpPath(root),
  };
}

/** The workspace a parsed token names. */
export async function openFileTarget(
  viewerId: string,
  target: ParsedFileTarget,
): Promise<OpenedFileTarget> {
  switch (target.kind) {
    case "machine":
      return openMachineFileTarget(viewerId, target.machineId);
    case "project":
      return openProjectFileTarget(viewerId, target.projectId);
    default:
      return openUserFileTarget(viewerId);
  }
}
