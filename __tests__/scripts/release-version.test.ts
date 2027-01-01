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

  function version(week: string) {
    return execFileSync("sh", [script, week], { cwd: dir, encoding: "utf8" }).trim();
  }

  it("starts a single-digit week at .0 without a leading zero", () => {
    expect(version("2027-W01")).toBe("2027.1.0");
    expect(version("2027-W09")).toBe("2027.9.0");
  });

  it("counts past the highest tag in the week", () => {
    git("tag", "2027.1.0");
    git("tag", "2027.1.2");

    expect(version("2027-W01")).toBe("2027.1.3");
  });

  it("keeps two-digit weeks and resets the patch counter each week", () => {
    git("tag", "2027.9.4");

    expect(version("2027-W09")).toBe("2027.9.5");
    expect(version("2027-W10")).toBe("2027.10.0");
  });

  it("ignores tags from other weeks and non-release tags", () => {
    git("tag", "2027.10.7");
    git("tag", "v2027.1.9");
    git("tag", "2027.1.1-rc.1");

    expect(version("2027-W01")).toBe("2027.1.0");
  });
});
