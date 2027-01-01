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

  it("starts a single-digit month at .0 without a leading zero", () => {
    expect(version("2027-01")).toBe("2027.1.0");
    expect(version("2027-09")).toBe("2027.9.0");
  });

  it("counts past the highest tag in the month", () => {
    git("tag", "2027.1.0");
    git("tag", "2027.1.2");

    expect(version("2027-01")).toBe("2027.1.3");
  });

  it("keeps two-digit months and resets the patch counter", () => {
    git("tag", "2026.12.23");

    expect(version("2026-12")).toBe("2026.12.24");
    expect(version("2027-01")).toBe("2027.1.0");
  });
});
