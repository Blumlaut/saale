import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Reading the workspace's gh login token for a GitHub read the web process
 * makes itself. The command runs the same gh the user signed in with, in the
 * workspace where that login lives.
 */

const mocks = vi.hoisted(() => ({
  runInWorkspace: vi.fn(),
  canExec: vi.fn(() => true),
}));

vi.mock("@/lib/sandbox/client", () => ({ canExec: mocks.canExec }));
vi.mock("@/lib/coder/git", () => ({ runInWorkspace: mocks.runInWorkspace }));

import { readGithubCliToken } from "@/lib/coder/github-token";

const USER = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canExec.mockReturnValue(true);
});

describe("readGithubCliToken", () => {
  it("asks gh in the workspace for the github.com token", async () => {
    mocks.runInWorkspace.mockResolvedValue({
      stdout: "gho_token_123\n",
      stderr: "",
      exitCode: 0,
    });

    await expect(readGithubCliToken(USER)).resolves.toBe("gho_token_123");
    expect(mocks.runInWorkspace).toHaveBeenCalledWith(
      USER,
      expect.objectContaining({
        cwd: ".",
        command: "gh auth token --hostname github.com",
      }),
    );
  });

  it("answers null when gh has no login", async () => {
    mocks.runInWorkspace.mockResolvedValue({
      stdout: "",
      stderr: "not logged into github.com",
      exitCode: 1,
    });

    await expect(readGithubCliToken(USER)).resolves.toBeNull();
  });

  it("skips the command when the deployment cannot run one", async () => {
    mocks.canExec.mockReturnValue(false);

    await expect(readGithubCliToken(USER)).resolves.toBeNull();
    expect(mocks.runInWorkspace).not.toHaveBeenCalled();
  });

  it("logs a workspace failure and answers null", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.runInWorkspace.mockRejectedValue(new Error("sandbox is down"));

    await expect(readGithubCliToken(USER)).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Failed to read the GitHub CLI token"),
      expect.any(Error),
    );
    error.mockRestore();
  });
});
