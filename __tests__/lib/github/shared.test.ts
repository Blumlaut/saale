import { describe, expect, it } from "vitest";
import {
  GITHUB_APP_PERMISSIONS,
  findDeviceCode,
  missingGithubAppPermissions,
  parseGithubHosts,
  sameGithubAppPermissions,
  trimGithubAppPermissions,
} from "@/lib/github/shared";

/** A `gh auth status --json hosts` answer, as gh 2.103 prints it. */
function hostsJson(entry: Record<string, unknown>, host = "github.com"): string {
  return JSON.stringify({ hosts: { [host]: [entry] } });
}

describe("parseGithubHosts", () => {
  it("reads the login, scopes and source of a gh login", () => {
    const probe = parseGithubHosts(
      hostsJson({
        state: "success",
        active: true,
        host: "github.com",
        login: "octocat",
        tokenSource: "/w/.config/gh/hosts.yml",
        scopes: "gist, read:org, repo, workflow",
        gitProtocol: "https",
      }),
    );

    expect(probe).toEqual({
      credential: {
        host: "github.com",
        login: "octocat",
        scopes: "gist, read:org, repo, workflow",
        gitProtocol: "https",
        source: "/w/.config/gh/hosts.yml",
      },
      // A stored login is also what the source decision may act on.
      stored: {
        host: "github.com",
        login: "octocat",
        scopes: "gist, read:org, repo, workflow",
        gitProtocol: "https",
        source: "/w/.config/gh/hosts.yml",
      },
      error: null,
    });
  });

  it("reports a token variable as the source", () => {
    const probe = parseGithubHosts(
      hostsJson({ state: "success", active: true, login: "octocat", tokenSource: "GH_TOKEN" }),
    );

    expect(probe.credential?.source).toBe("GH_TOKEN");
  });

  it("has no credential when gh holds none", () => {
    expect(parseGithubHosts('{"hosts":{}}')).toEqual({
      credential: null,
      stored: null,
      error: null,
    });
  });

  it("reports a token GitHub refused instead of a connection", () => {
    const probe = parseGithubHosts(
      hostsJson({
        state: "error",
        active: true,
        login: "",
        tokenSource: "GH_TOKEN",
        error: "non-200 OK status code: 401 Unauthorized body: Bad credentials",
      }),
    );

    expect(probe.credential).toBeNull();
    expect(probe.error).toContain("401 Unauthorized");
  });

  it("takes the active host when an enterprise host is listed too", () => {
    const stdout = JSON.stringify({
      hosts: {
        "ghe.example.com": [{ active: false, login: "someone-else", tokenSource: "/gh/hosts.yml" }],
        "github.com": [{ active: true, login: "octocat", tokenSource: "/gh/hosts.yml" }],
      },
    });

    expect(parseGithubHosts(stdout).credential?.login).toBe("octocat");
  });

  it("has nothing to say about output that is not a status", () => {
    expect(parseGithubHosts("")).toEqual({ credential: null, stored: null, error: null });
    expect(parseGithubHosts("You are not logged into any GitHub hosts.")).toEqual({
      credential: null,
      stored: null,
      error: null,
    });
  });

  it("ignores a login against another host", () => {
    // This feature speaks to github.com only, so an enterprise login must not
    // answer for it — the source decision would take it as the workspace login.
    const probe = parseGithubHosts(
      JSON.stringify({
        hosts: {
          "ghe.example.com": [
            {
              host: "ghe.example.com",
              active: true,
              state: "success",
              login: "octocat",
              tokenSource: "/w/.config/gh/hosts.yml",
            },
          ],
        },
      }),
    );

    expect(probe.credential?.host).toBe("ghe.example.com");
    expect(probe.stored).toBeNull();
  });

  it("keeps a stored login apart from a token it was handed", () => {
    // The shape gh really prints with GH_TOKEN set: the variable is the active
    // entry, the login it stored is a second one.
    const probe = parseGithubHosts(
      JSON.stringify({
        hosts: {
          "github.com": [
            {
              host: "github.com",
              active: true,
              state: "success",
              login: "octocat",
              tokenSource: "GH_TOKEN",
            },
            {
              host: "github.com",
              active: false,
              state: "success",
              login: "octocat",
              tokenSource: "/w/.config/gh/hosts.yml",
            },
          ],
        },
      }),
    );

    expect(probe.credential?.source).toBe("GH_TOKEN");
    expect(probe.stored?.source).toBe("/w/.config/gh/hosts.yml");
  });
});

describe("findDeviceCode", () => {
  it("reads the code gh prints before polling", () => {
    const output = [
      "! Failed to copy one-time code to clipboard",
      "! First copy your one-time code: 1b47-abe8",
      "Open this URL to continue in your web browser: https://github.com/login/device",
    ].join("\n");

    expect(findDeviceCode(output)).toBe("1B47-ABE8");
  });

  it("waits while the code is still on its way", () => {
    expect(findDeviceCode("The value of the GH_TOKEN environment variable is being used")).toBe(
      null,
    );
  });

  it("ignores a code typed into something else", () => {
    expect(findDeviceCode("First copy your one-time code: 12AB")).toBeNull();
  });
});

describe("missingGithubAppPermissions", () => {
  it("names only what the app does not hold, and counts write as covering read", () => {
    const missing = missingGithubAppPermissions({
      contents: "write",
      pull_requests: "write",
      issues: "read",
      workflows: "write",
      // Asked for as read, granted as write: nothing is missing here.
      checks: "write",
    });

    expect(missing.map((entry) => entry.name)).toEqual(["actions", "metadata"]);
    expect(missing[0]?.why).toMatch(/CI run/);

    expect(
      missingGithubAppPermissions({
        contents: "write",
        pull_requests: "write",
        issues: "read",
        workflows: "write",
        actions: "read",
        checks: "read",
        metadata: "read",
      }),
    ).toEqual([]);
  });

  it("counts a write grant as covering every read requirement", () => {
    const allWrite = Object.fromEntries(
      GITHUB_APP_PERMISSIONS.map((entry) => [entry.name, "write"]),
    );

    expect(missingGithubAppPermissions(allWrite)).toEqual([]);
  });

  it("treats an unknown set as missing everything, rather than as complete", () => {
    expect(missingGithubAppPermissions(null).map((entry) => entry.name)).toEqual(
      GITHUB_APP_PERMISSIONS.map((entry) => entry.name),
    );
  });
});

describe("trimGithubAppPermissions", () => {
  const chat = { contents: "write", checks: "read", workflows: "write" };

  it("keeps what the app holds and names what it does not", () => {
    expect(trimGithubAppPermissions(chat, { contents: "write", checks: "write" })).toEqual({
      permissions: { contents: "write", checks: "read" },
      dropped: ["workflows"],
    });
  });

  it("drops a write ask the app only holds as read", () => {
    expect(
      trimGithubAppPermissions(chat, { contents: "read", checks: "read", workflows: "write" }),
    ).toEqual({
      permissions: { checks: "read", workflows: "write" },
      dropped: ["contents"],
    });
  });

  it("passes the ask through when the app's permissions were never read", () => {
    expect(trimGithubAppPermissions(chat, null)).toEqual({ permissions: chat, dropped: [] });
  });
});

describe("sameGithubAppPermissions", () => {
  it("treats the same set in another key order as equal", () => {
    expect(
      sameGithubAppPermissions(
        { contents: "write", workflows: "write" },
        { workflows: "write", contents: "write" },
      ),
    ).toBe(true);
  });

  it("sees a different level, an extra name and a missing set", () => {
    expect(sameGithubAppPermissions({ contents: "write" }, { contents: "read" })).toBe(false);
    expect(
      sameGithubAppPermissions({ contents: "write" }, { contents: "write", checks: "read" }),
    ).toBe(false);
    expect(sameGithubAppPermissions({ contents: "write" }, null)).toBe(false);
  });
});
