import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withCredentialHelper, withoutCredentialHelper } from "@/lib/coder/gitconfig";
import {
  GITHUB_CREDENTIAL_FILE,
  GITHUB_HELPER_FILE,
  applyGithubHelper,
  githubGhShimScript,
  githubHelperCommand,
  githubHelperScript,
} from "@/lib/github/credentials";
import { credentialPolicyFor } from "@/lib/github/policy";
import { GITHUB_HOST_URL } from "@/lib/github/shared";
import { userIdentity } from "@/lib/sandbox/identity";

const USER = "user-1";
const SUBSECTION = "https://github.com";

/** The `[credential "https://github.com"]` subsection the tests write. */
const HEADER = `[credential "${SUBSECTION}"]`;

/** What `gh auth setup-git` leaves behind. */
const GH_HELPER = "\thelper = !/usr/bin/gh auth git-credential";

// ─── The file transformation ─────────────────────────────────────────────────

describe("withCredentialHelper", () => {
  it("adds the subsection to a config that has none", () => {
    const body = withCredentialHelper(
      "[user]\n\tname = Ada\n",
      SUBSECTION,
      "!/w/.local/bin/helper",
    );

    expect(body).toBe(
      ["[user]", "\tname = Ada", HEADER, "\thelper = !/w/.local/bin/helper", ""].join("\n"),
    );
  });

  it("replaces the helper the GitHub CLI installed", () => {
    const existing = ["[user]", "\tname = Ada", HEADER, GH_HELPER, ""].join("\n");

    const body = withCredentialHelper(existing, SUBSECTION, "!/w/.local/bin/helper");

    expect(body).toContain("\thelper = !/w/.local/bin/helper");
    expect(body).not.toContain("gh auth git-credential");
    // The rest of the file is the user's.
    expect(body).toContain("name = Ada");
  });

  it("removes the helpers it is asked for and keeps the rest", () => {
    const existing = [HEADER, "\thelper = ", GH_HELPER, "\thelper = !/w/h", ""].join("\n");

    const body = withoutCredentialHelper(existing, SUBSECTION, (helper) => helper === "!/w/h");

    expect(body).toBe([HEADER, "\thelper = ", GH_HELPER, ""].join("\n"));
  });

  it("keeps the subsection header when every helper in it goes", () => {
    const existing = [HEADER, "\thelper = ", GH_HELPER, ""].join("\n");

    const body = withoutCredentialHelper(existing, SUBSECTION, () => true);

    expect(body).not.toContain("helper =");
    // The subsection itself stays: another entry may be added to it later.
    expect(body).toContain(HEADER);
  });

  it("is idempotent", () => {
    const strip = (body: string) =>
      withoutCredentialHelper(body, SUBSECTION, (helper) => helper === "!/w/h");
    const once = strip([HEADER, "\thelper = !/w/h", GH_HELPER, ""].join("\n"));

    expect(strip(once)).toBe(once);
  });

  it("leaves another host and a bare credential section alone", () => {
    const existing = [
      "[credential]",
      "\thelper = !/usr/bin/my-helper",
      '[credential "https://gist.github.com"]',
      "\thelper = !/usr/bin/gh auth git-credential",
      "",
    ].join("\n");

    const body = withCredentialHelper(existing, SUBSECTION, "!/w/.local/bin/helper");

    expect(body).toContain("\thelper = !/usr/bin/my-helper");
    expect(body).toContain("\thelper = !/usr/bin/gh auth git-credential");
    // Our subsection was appended, the others untouched.
    expect(body.split(HEADER).length - 1).toBe(1);
  });

  it("is idempotent", () => {
    const once = withCredentialHelper("[user]\n\tname = Ada\n", SUBSECTION, "!/w/h");
    const twice = withCredentialHelper(once, SUBSECTION, "!/w/h");

    expect(twice).toBe(once);
  });

  it("keeps a subsection that already matches byte-identical", () => {
    const existing = [HEADER, "\thelper = !/w/h", ""].join("\n");

    expect(withCredentialHelper(existing, SUBSECTION, "!/w/h")).toBe(existing);
  });
});

// ─── The workspace ──────────────────────────────────────────────────────────

describe("applyGithubHelper", () => {
  let dir: string;
  const originalDir = process.env.SANDBOX_WORKSPACES_DIR;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-github-helper-"));
    process.env.SANDBOX_WORKSPACES_DIR = dir;
  });

  afterEach(async () => {
    process.env.SANDBOX_WORKSPACES_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const configPath = () => path.join(dir, userIdentity(USER), ".gitconfig");

  it("points git at the app's helper when the app is the source", async () => {
    await applyGithubHelper(USER, "app");

    const body = await fs.readFile(configPath(), "utf8");
    expect(body).toContain(`[credential "${GITHUB_HOST_URL}"]`);
    expect(body).toContain(`\thelper = ${githubHelperCommand(USER)}`);
    expect(body).toContain(GITHUB_HELPER_FILE);
  });

  it("takes the app's helper away when the CLI owns the credential", async () => {
    await applyGithubHelper(USER, "app");
    await applyGithubHelper(USER, "cli");

    const body = await fs.readFile(configPath(), "utf8");
    expect(body).not.toContain(githubHelperCommand(USER));
    expect(body).not.toContain("helper =");
  });

  it("keeps a helper the app did not write when the source is not the app", async () => {
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(configPath(), [HEADER, GH_HELPER, ""].join("\n"));

    // With the app the entry is replaced; without it the CLI's helper is the
    // only credential a plain `git push` has, so it stays as gh wrote it.
    await applyGithubHelper(USER, "app");
    const withApp = await fs.readFile(configPath(), "utf8");
    expect(withApp).not.toContain("gh auth git-credential");

    await applyGithubHelper(USER, "");

    const body = await fs.readFile(configPath(), "utf8");
    expect(body).not.toContain(githubHelperCommand(USER));
  });

  it("leaves a helper gh wrote in place when the source is not the app", async () => {
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(configPath(), [HEADER, GH_HELPER, ""].join("\n"));

    await applyGithubHelper(USER, "");
    await applyGithubHelper(USER, "cli");

    expect(await fs.readFile(configPath(), "utf8")).toBe([HEADER, GH_HELPER, ""].join("\n"));
  });

  it("writes nothing when the source is not the app and there is no config", async () => {
    await applyGithubHelper(USER, "cli");

    await expect(fs.readFile(configPath(), "utf8")).rejects.toThrow();
  });

  it("leaves a matching config untouched", async () => {
    await applyGithubHelper(USER, "app");
    const before = await fs.stat(configPath());

    await applyGithubHelper(USER, "app");

    const after = await fs.stat(configPath());
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("keeps a third-party helper out of the way while the app is active", async () => {
    await fs.mkdir(path.dirname(configPath()), { recursive: true });
    await fs.writeFile(
      configPath(),
      [
        "[user]",
        "\tname = Ada",
        `[credential "${GITHUB_HOST_URL}"]`,
        "\thelper = !/usr/bin/gh auth git-credential",
        "",
      ].join("\n"),
    );

    await applyGithubHelper(USER, "app");

    const body = await fs.readFile(configPath(), "utf8");
    expect(body.match(/helper =/g)).toHaveLength(1);
    expect(body).toContain(githubHelperCommand(USER));
  });

  it("knows where the app's credential file goes", () => {
    expect(GITHUB_CREDENTIAL_FILE).toBe(".saale/github.json");
    expect(GITHUB_HELPER_FILE).toBe(".local/bin/saale-git-credential");
  });
});

// ─── The helper script itself ───────────────────────────────────────────────

describe("githubHelperScript", () => {
  let dir: string;
  const originalDir = process.env.SANDBOX_WORKSPACES_DIR;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-github-script-"));
    process.env.SANDBOX_WORKSPACES_DIR = dir;
  });

  afterEach(async () => {
    process.env.SANDBOX_WORKSPACES_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** Write the script and the token file where the workspace would carry them. */
  async function install(token: string | null): Promise<string> {
    const root = path.join(dir, userIdentity(USER));
    const script = path.join(root, GITHUB_HELPER_FILE);
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.mkdir(path.dirname(path.join(root, GITHUB_CREDENTIAL_FILE)), { recursive: true });
    await fs.writeFile(script, githubHelperScript(USER));
    if (token) {
      await fs.writeFile(path.join(root, GITHUB_CREDENTIAL_FILE), JSON.stringify({ token }));
    }
    return script;
  }

  // The script prefers $GH_TOKEN, and an agent running the suite has one of its own.
  const ask = (script: string) => {
    const env = { ...process.env };
    delete env.GH_TOKEN;
    return execFileSync("sh", [script, "get"], {
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
      env,
    });
  };

  it("answers git with the token it finds", async () => {
    const script = await install("ghs_installation_token");

    const answer = ask(script);

    expect(answer).toContain("username=x-access-token");
    expect(answer).toContain("password=ghs_installation_token");
  });

  it("prefers a token from the environment over the file", async () => {
    // That is the per-chat token: the environment of one command, not the
    // workspace-wide file.
    const script = await install("ghs_workspace");

    const answer = execFileSync("sh", [script, "get"], {
      input: "protocol=https\nhost=github.com\n\n",
      encoding: "utf8",
      env: { ...process.env, GH_TOKEN: "ghs_one_chat" },
    });

    expect(answer).toContain("password=ghs_one_chat");
    expect(answer).not.toContain("ghs_workspace");
  });

  it("gives the agent's own gh the app's token", async () => {
    const root = path.join(dir, userIdentity(USER));
    const shim = githubGhShimScript(USER);

    // The shim is what makes `gh pr create` behave for a command the model runs
    // itself: in app mode the CLI has been signed out of the workspace.
    expect(shim).toContain(`"${path.join(root, GITHUB_CREDENTIAL_FILE)}"`);
    expect(shim).toContain("export GH_TOKEN");
    // A chat with no GitHub credential carries this: both readers of the token
    // file refuse on their own, not only because git's helper list is reset.
    expect(shim).toContain("SAALE_NO_GITHUB_CREDENTIAL");
    expect(shim).toContain("exit 1");

    const helper = githubHelperScript(USER);
    expect(helper).toContain("SAALE_NO_GITHUB_CREDENTIAL");
    // The message names no cause: the variable is set for three different ones.
    expect(shim).toContain("carries no GitHub credential");
    expect(helper).toContain("carries no GitHub credential");
    expect(shim).toContain("exec /usr/bin/gh");
  });

  it("hands the request to the GitHub CLI when there is no token", async () => {
    const script = await install(null);
    const body = await fs.readFile(script, "utf8");

    // Asserted structurally: whether gh answers depends on the machine the test
    // runs on, and a build host may well be logged in. What matters is that the
    // helper delegates instead of failing, so a stale token degrades to the CLI.
    expect(body).toContain("exec /usr/bin/gh auth git-credential");
    // The one early exit is the refusal for a chat that may not use GitHub at
    // all; without that variable the script always ends up at the CLI.
    expect(body.split("exit 1").length - 1).toBe(1);
    expect(body.indexOf("SAALE_NO_GITHUB_CREDENTIAL")).toBeLessThan(
      body.indexOf("exec /usr/bin/gh auth git-credential"),
    );
  });
});

// ─── Which token the agent's own gh carries ─────────────────────────────────

/**
 * GitHub names the token's owner as the author of what it creates, so the shim
 * has to pick between the chat's token and the workspace's own. The script is
 * run for real against a stand-in for the binary, so the choice is observed the
 * way `gh` sees it: as the `GH_TOKEN` it was handed.
 */
describe("the gh shim's token", () => {
  let dir: string;
  const originalDir = process.env.SANDBOX_WORKSPACES_DIR;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-gh-shim-"));
    process.env.SANDBOX_WORKSPACES_DIR = dir;
  });

  afterEach(async () => {
    process.env.SANDBOX_WORKSPACES_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** Write the shim beside the workspace token, and run it with `args`. */
  async function run(args: string[], env: Record<string, string>): Promise<string> {
    const root = path.join(dir, userIdentity(USER));
    const script = path.join(root, ".local/bin/saale-gh-shim-test");
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.mkdir(path.dirname(path.join(root, GITHUB_CREDENTIAL_FILE)), { recursive: true });
    await fs.writeFile(
      path.join(root, GITHUB_CREDENTIAL_FILE),
      JSON.stringify({ token: "ghu_person" }),
    );
    // The binary is replaced by one that prints the token it was handed.
    await fs.writeFile(
      script,
      githubGhShimScript(USER).replace(
        'exec /usr/bin/gh "$@"',
        "exec /bin/sh -c 'echo \"$GH_TOKEN\"'",
      ),
    );
    return execFileSync("sh", [script, ...args], {
      encoding: "utf8",
      // A bare environment: the suite's own GH_TOKEN must not decide anything.
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: root, ...env },
    }).trim();
  }

  it("gives a pull request the person's own token", async () => {
    // The installation token names the app; whoever opens the pull request has
    // to be the person, so the workspace's token wins for what GitHub attributes.
    const token = await run(["pr", "create", "--fill"], {
      GH_TOKEN: "ghs_chat",
      SAALE_GITHUB_SCOPED_TOKEN: "1",
    });

    expect(token).toBe("ghu_person");
  });

  it("gives an issue the person's own token", async () => {
    const token = await run(["issue", "create"], {
      GH_TOKEN: "ghs_chat",
      SAALE_GITHUB_SCOPED_TOKEN: "1",
    });

    expect(token).toBe("ghu_person");
  });

  it("keeps the chat's token for anything that is not attributed", async () => {
    // A push stays inside the installation's ceiling.
    const token = await run(["pr", "view", "12"], {
      GH_TOKEN: "ghs_chat",
      SAALE_GITHUB_SCOPED_TOKEN: "1",
    });

    expect(token).toBe("ghs_chat");
  });

  it("keeps the account's own variable when the instance prefers it", async () => {
    const token = await run(["pr", "create"], { GH_TOKEN: "ghp_own" });

    expect(token).toBe("ghp_own");
  });

  it("reads the token file when the command carries none", async () => {
    const token = await run(["pr", "view", "12"], {});

    expect(token).toBe("ghu_person");
  });
});

// ─── One credential per command ─────────────────────────────────────────────

describe("credentialPolicyFor", () => {
  it("delivers the app's token and drops the account's own", () => {
    expect(credentialPolicyFor("app", "app")).toEqual({
      injectAppToken: true,
      stripUserToken: true,
    });
  });

  it("leaves the account's own token alone when the instance says it wins", () => {
    expect(credentialPolicyFor("app", "variable")).toEqual({
      injectAppToken: false,
      stripUserToken: false,
    });
  });

  it("has no opinion while the CLI is the source", () => {
    for (const precedence of ["app", "variable"] as const) {
      expect(credentialPolicyFor("cli", precedence)).toEqual({
        injectAppToken: false,
        stripUserToken: false,
      });
      expect(credentialPolicyFor("", precedence)).toEqual({
        injectAppToken: false,
        stripUserToken: false,
      });
    }
  });

  it("never asks for both at once", () => {
    for (const source of ["app", "cli", ""] as const) {
      for (const precedence of ["app", "variable"] as const) {
        const policy = credentialPolicyFor(source, precedence);
        // The account's token is only taken away when the app's token replaces
        // it — stripping without delivering would leave a command with none.
        expect(policy.stripUserToken && !policy.injectAppToken).toBe(false);
      }
    }
  });
});
