import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = path.join(process.cwd(), "scripts/release-version.sh");

describe("scripts/release-version.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "release-version-"));
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function git(...args: string[]) {
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  }

  function version(month: string) {
    return execFileSync("sh", [script, month], { cwd: dir, encoding: "utf8" }).trim();
  }

  it("starts a padded month at .0", () => {
    expect(version("2027-01")).toBe("2027.01.0");
    expect(version("2027-09")).toBe("2027.09.0");
    expect(version("2027-10")).toBe("2027.10.0");
  });

  it("counts past the highest tag in the month", () => {
    git("tag", "2027.01.0");
    git("tag", "2027.01.2");

    expect(version("2027-01")).toBe("2027.01.3");
  });

  it("resets the counter each month and ignores other months", () => {
    git("tag", "2027.01.5");
    git("tag", "v2027.02.9");
    git("tag", "2027.02.1-rc.1");

    expect(version("2027-02")).toBe("2027.02.0");
  });
});
