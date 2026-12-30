import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ resolveGithubAccess: vi.fn() }));
vi.mock("@/lib/github/access", () => access);

import { listUserRepositories } from "@/lib/github/user-repositories";

const REPO = {
  id: 10,
  name: "saale",
  full_name: "acme/saale",
  clone_url: "https://github.com/acme/saale.git",
  html_url: "https://github.com/acme/saale",
  private: false,
  default_branch: "main",
};

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
});

describe("listUserRepositories", () => {
  it("answers empty when no credential is set up", async () => {
    access.resolveGithubAccess.mockResolvedValue(null);
    await expect(listUserRepositories("user-1")).resolves.toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lists the repositories the credential sees, newest first", async () => {
    access.resolveGithubAccess.mockResolvedValue({ token: "tok", kind: "variable" });
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse([
        REPO,
        { ...REPO, id: 11, name: "site", full_name: "acme/site", private: true },
      ]),
    );

    await expect(listUserRepositories("user-1")).resolves.toEqual([
      {
        id: "10",
        name: "saale",
        fullName: "acme/saale",
        cloneUrl: "https://github.com/acme/saale.git",
        htmlUrl: "https://github.com/acme/saale",
        isPrivate: false,
        defaultBranch: "main",
      },
      {
        id: "11",
        name: "site",
        fullName: "acme/site",
        cloneUrl: "https://github.com/acme/saale.git",
        htmlUrl: "https://github.com/acme/saale",
        isPrivate: true,
        defaultBranch: "main",
      },
    ]);
    const url = String(vi.mocked(fetch).mock.calls[0]?.[0]);
    expect(url).toContain("/user/repos");
    expect(url).toContain("affiliation=owner,collaborator,organization_member");
    const headers = vi.mocked(fetch).mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
  });

  it("turns a refused list into a readable error", async () => {
    access.resolveGithubAccess.mockResolvedValue({ token: "tok", kind: "cli" });
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ message: "Bad credentials" }, 401));
    await expect(listUserRepositories("user-1")).rejects.toThrow("GitHub answered 401.");
  });
});
