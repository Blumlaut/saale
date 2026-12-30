import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ withSession: (handler: unknown) => handler }));
vi.mock("@/lib/chat/route", () => session);

const lib = vi.hoisted(() => {
  class GithubRepositoriesError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "GithubRepositoriesError";
    }
  }
  return { GithubRepositoriesError, listUserRepositories: vi.fn() };
});
vi.mock("@/lib/github", () => lib);

import { GET } from "@/app/api/coder/projects/repositories/route";

function call() {
  return (GET as unknown as (args: { userId: string }) => Promise<Response>)({
    userId: "user-1",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  lib.listUserRepositories.mockResolvedValue([]);
});

describe("GET /api/coder/projects/repositories", () => {
  it("returns the repositories for the session user", async () => {
    lib.listUserRepositories.mockResolvedValue([
      {
        id: "10",
        name: "saale",
        fullName: "acme/saale",
        cloneUrl: "https://github.com/acme/saale.git",
        htmlUrl: "https://github.com/acme/saale",
        isPrivate: false,
        defaultBranch: "main",
      },
    ]);
    const response = await call();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      repositories: [
        {
          id: "10",
          name: "saale",
          fullName: "acme/saale",
          cloneUrl: "https://github.com/acme/saale.git",
          htmlUrl: "https://github.com/acme/saale",
          isPrivate: false,
          defaultBranch: "main",
        },
      ],
    });
    expect(lib.listUserRepositories).toHaveBeenCalledWith("user-1");
  });

  it("maps a GitHub refusal to a 502", async () => {
    lib.listUserRepositories.mockRejectedValue(
      new lib.GithubRepositoriesError("GitHub answered 401."),
    );
    const response = await call();
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "GitHub answered 401." });
  });
});
