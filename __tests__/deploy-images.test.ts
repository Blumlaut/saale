import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The skills Saale ships are read from disk beside the app, and an image that
 * loses them fails quietly: sessions are simply offered one skill fewer and the
 * prompt drops the block that names it. Nothing throws, so the only thing that
 * can notice is a test of the build itself.
 */

const ROOT = path.resolve(__dirname, "..");

function dockerfile(): string {
  return fs.readFileSync(path.join(ROOT, "Dockerfile"), "utf8");
}

/** One `FROM … AS name` stage, from its header to the next one. */
function stage(name: string): string {
  const sections = dockerfile().split(/^FROM /m);
  const found = sections.find((section) => new RegExp(`^\\S+ AS ${name}\\b`, "m").test(section));
  if (!found) throw new Error(`The Dockerfile has no "${name}" stage.`);
  return found;
}

describe("images that read the shipped skills", () => {
  it("traces them into the standalone build", () => {
    // Next copies only what a route imports; a directory read at run time has to
    // be named, or the standalone image ships without it.
    const config = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");

    expect(config).toMatch(/outputFileTracingIncludes\s*:/);
    expect(config).toContain('"./skills/**"');
  });

  it("builds them into the worker image, which runs its own sessions", () => {
    // The worker answers Telegram messages through a Pi session of its own, and
    // that session loads a skill by reading the path it was told about.
    expect(stage("production-worker")).toMatch(/COPY --from=build-worker \/app\/skills \.\/skills/);
  });

  it("carries the directory into every stage that copies one", () => {
    // The build stages hand files to the runtime images through `COPY --from`,
    // so a stage that never sees the source tree has nothing to pass on.
    expect(stage("build-worker")).toMatch(/^COPY \. \.$/m);
    expect(stage("build")).toMatch(/^COPY \. \.$/m);
  });
});
