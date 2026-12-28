import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFs = vi.hoisted(() => ({
  stat: vi.fn(),
  mkdir: vi.fn(),
  chmod: vi.fn(),
  chown: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ default: mockFs }));

import { chownOwned, mkdirOwned } from "@/lib/files/ownership";

const OWNER = { uid: 2000, gid: 2001 };

function missing(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOENT: no such file or directory, stat '${path}'`), {
    code: "ENOENT",
  });
}

/** The directories that already exist, everything else stats as missing. */
function existing(...paths: string[]) {
  const present = new Set(["/", ...paths]);
  mockFs.stat.mockImplementation(async (target: string) => {
    if (!present.has(target)) throw missing(target);
    return {};
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mockFs.mkdir.mockResolvedValue(undefined);
  mockFs.chmod.mockResolvedValue(undefined);
  mockFs.chown.mockResolvedValue(undefined);
});

describe("chownOwned", () => {
  it("hands the path to the owner", async () => {
    await chownOwned("/w/u1/file.txt", OWNER);

    expect(mockFs.chown).toHaveBeenCalledWith("/w/u1/file.txt", 2000, 2001);
  });

  it("leaves the path alone while no owner is configured", async () => {
    await chownOwned("/w/u1/file.txt", null);

    expect(mockFs.chown).not.toHaveBeenCalled();
  });

  it("logs a refused handover and does not throw", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockFs.chown.mockRejectedValue(new Error("EPERM"));

    await expect(chownOwned("/w/u1/file.txt", OWNER)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("mkdirOwned", () => {
  it("creates the folder and hands over every directory it made", async () => {
    existing("/w/u1");

    await mkdirOwned("/w/u1/projects/app", OWNER, { mode: 0o770 });

    expect(mockFs.mkdir).toHaveBeenCalledWith("/w/u1/projects/app", {
      recursive: true,
      mode: 0o770,
    });
    // The umask would leave it 0750, so the mode is set again.
    expect(mockFs.chmod).toHaveBeenCalledWith("/w/u1/projects/app", 0o770);
    expect(mockFs.chown.mock.calls).toEqual([
      ["/w/u1/projects", 2000, 2001],
      ["/w/u1/projects/app", 2000, 2001],
    ]);
  });

  it("creates what is missing without asking for a mode", async () => {
    existing("/w/u1/projects");

    await mkdirOwned("/w/u1/projects/app", OWNER);

    expect(mockFs.mkdir).toHaveBeenCalledWith("/w/u1/projects/app", { recursive: true });
    expect(mockFs.chmod).not.toHaveBeenCalled();
    expect(mockFs.chown.mock.calls).toEqual([["/w/u1/projects/app", 2000, 2001]]);
  });

  it("creates the folder but hands nothing over while no owner is configured", async () => {
    existing("/w/u1");

    await mkdirOwned("/w/u1/projects", null);

    expect(mockFs.mkdir).toHaveBeenCalledWith("/w/u1/projects", { recursive: true });
    expect(mockFs.chown).not.toHaveBeenCalled();
  });

  it("keeps creating the folder when one handover is refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    existing("/w/u1");
    mockFs.chown.mockRejectedValueOnce(new Error("EPERM"));

    await mkdirOwned("/w/u1/projects/app", OWNER);

    expect(mockFs.chown).toHaveBeenCalledTimes(2);
    expect(mockFs.chown).toHaveBeenLastCalledWith("/w/u1/projects/app", 2000, 2001);
    error.mockRestore();
  });

  it("surfaces a stat failure that is not a missing path", async () => {
    mockFs.stat.mockRejectedValue(
      Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
    );

    await expect(mkdirOwned("/w/u1/projects", OWNER)).rejects.toThrow("EACCES");
    expect(mockFs.mkdir).not.toHaveBeenCalled();
  });
});
