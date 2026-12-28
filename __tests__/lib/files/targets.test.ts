import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProjectAccess, type ProjectAccess } from "@/lib/cowork/access";
import { FilePathEscapeError, FileTargetError } from "@/lib/files/errors";
import { openFileTarget, openProjectFileTarget, projectRoots } from "@/lib/files/targets";
import { resolveRequestPath } from "@/lib/files/request";
import { userIdentity } from "@/lib/sandbox/identity";

vi.mock("@/lib/cowork/access", () => ({
  resolveProjectAccess: vi.fn(),
}));

const OWNER = "owner-1";
const VIEWER = "viewer-1";
const SLUG = "saale-web";

let workspacesRoot: string;
let ownerRoot: string;

beforeAll(async () => {
  workspacesRoot = await fs.mkdtemp(path.join(os.tmpdir(), "saale-targets-"));
  vi.stubEnv("SANDBOX_WORKSPACES_DIR", workspacesRoot);
  vi.stubEnv("SANDBOX_USER", "root");
  ownerRoot = path.join(workspacesRoot, userIdentity(OWNER));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(workspacesRoot, { recursive: true, force: true });
});

/** Write a file at a workspace-relative path in the owner's workspace. */
async function writeOwned(relative: string, content: string): Promise<string> {
  const absolute = path.join(ownerRoot, relative);
  await fs.mkdir(path.dirname(absolute), { recursive: true });
  await fs.writeFile(absolute, content);
  return absolute;
}

beforeEach(async () => {
  vi.mocked(resolveProjectAccess).mockReset();
  await fs.rm(ownerRoot, { recursive: true, force: true });
  await fs.mkdir(ownerRoot, { recursive: true });
});

function projectAccess(isOwner: boolean): ProjectAccess {
  return {
    project: {
      id: "proj1",
      userId: OWNER,
      name: "Saale web",
      slug: SLUG,
      repoPath: `projects/${SLUG}`,
      originUrl: null,
      defaultBranch: "main",
      kind: "code",
      chatMode: "worktree",
    },
    ownerId: OWNER,
    isOwner,
  };
}

describe("openProjectFileTarget", () => {
  it("roots a project target at the owner's workspace", async () => {
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(true));

    const opened = await openProjectFileTarget(OWNER, "proj1");

    expect(resolveProjectAccess).toHaveBeenCalledWith(OWNER, "proj1");
    expect(opened.info).toMatchObject({
      id: "project:proj1",
      label: "Saale web",
      root: ownerRoot,
    });
    expect(opened.provider.root).toBe(ownerRoot);
  });

  it("refuses a project the viewer cannot reach", async () => {
    vi.mocked(resolveProjectAccess).mockResolvedValue(null);

    await expect(openProjectFileTarget(VIEWER, "proj1")).rejects.toMatchObject({
      name: "FileTargetError",
      status: 404,
    });
  });

  it("lets the owner browse their whole workspace", async () => {
    const elsewhere = await writeOwned("notes.md", "mine");
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(true));

    const opened = await openProjectFileTarget(OWNER, "proj1");

    await expect(opened.provider.read(elsewhere)).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });
  });

  it("holds a member to the project's folders", async () => {
    const repo = await writeOwned(`projects/${SLUG}/readme.md`, "repo");
    const worktree = await writeOwned(`worktrees/${SLUG}/c-1/notes.md`, "worktree");
    const elsewhere = await writeOwned("notes.md", "the owner's own");
    const otherProject = await writeOwned("projects/other/plan.md", "another project");
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));

    const opened = await openProjectFileTarget(VIEWER, "proj1");

    await expect(opened.provider.read(repo)).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });
    await expect(opened.provider.read(worktree)).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });
    await expect(opened.provider.list(ownerRoot)).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(opened.provider.read(elsewhere)).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(opened.provider.read(otherProject)).rejects.toBeInstanceOf(FilePathEscapeError);
  });

  it("stages a member's upload in the project's own scratch", async () => {
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));

    const opened = await openProjectFileTarget(VIEWER, "proj1");
    const staging = path.join(ownerRoot, ".tmp", "projects", SLUG);

    await opened.provider.createDirectory(staging);
    await opened.provider.write(path.join(staging, "upload-abc123"), Buffer.from("x"));
    await expect(opened.provider.read(path.join(staging, "upload-abc123"))).resolves.toMatchObject({
      buffer: Buffer.from("x"),
    });

    const elsewhere = await writeOwned(".tmp/upload-other", "another chat's upload");
    await expect(opened.provider.read(elsewhere)).rejects.toBeInstanceOf(FilePathEscapeError);
  });

  it("opens the project repo when a member asks for no path, and follows workspace-relative paths", async () => {
    await writeOwned(`projects/${SLUG}/readme.md`, "repo");
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));

    const opened = await openProjectFileTarget(VIEWER, "proj1");
    const repoRoot = path.join(ownerRoot, "projects", SLUG);

    expect(resolveRequestPath(opened, null)).toBe(repoRoot);
    expect(resolveRequestPath(opened, `projects/${SLUG}`)).toBe(repoRoot);
  });

  it("refuses to rename or remove a confined project root", async () => {
    await writeOwned(`projects/${SLUG}/readme.md`, "repo");
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));
    const opened = await openProjectFileTarget(VIEWER, "proj1");
    const repoRoot = path.join(ownerRoot, "projects", SLUG);

    await expect(opened.provider.remove(repoRoot)).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(
      opened.provider.rename(repoRoot, path.join(ownerRoot, "projects", "renamed")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
  });

  it("refuses a member's symlink out of the project", async () => {
    await writeOwned("notes.md", "the owner's own");
    await writeOwned(`projects/${SLUG}/readme.md`, "repo");
    await fs.symlink(
      path.join(ownerRoot, "notes.md"),
      path.join(ownerRoot, "projects", SLUG, "link.md"),
    );
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));

    const opened = await openProjectFileTarget(VIEWER, "proj1");

    await expect(
      opened.provider.read(path.join(ownerRoot, "projects", SLUG, "link.md")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
  });
});

describe("projectRoots", () => {
  it("names the repo, its worktrees and the upload scratch", () => {
    expect(projectRoots("/w/user-a", SLUG)).toEqual([
      `/w/user-a/projects/${SLUG}`,
      `/w/user-a/worktrees/${SLUG}`,
      `/w/user-a/.tmp/projects/${SLUG}`,
    ]);
  });

  it("refuses a slug that climbs out of the workspace", () => {
    expect(() => projectRoots("/w/user-a", "../../etc")).toThrow(FilePathEscapeError);
  });
});

describe("openFileTarget", () => {
  it("opens a project token", async () => {
    vi.mocked(resolveProjectAccess).mockResolvedValue(projectAccess(false));

    const opened = await openFileTarget(VIEWER, { kind: "project", projectId: "proj1" });

    expect(opened.info.id).toBe("project:proj1");
  });

  it("answers 404 for a project token with no access", async () => {
    vi.mocked(resolveProjectAccess).mockResolvedValue(null);

    await expect(
      openFileTarget(VIEWER, { kind: "project", projectId: "proj1" }),
    ).rejects.toBeInstanceOf(FileTargetError);
  });
});
