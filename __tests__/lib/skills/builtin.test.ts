import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  builtinSkillsDir,
  isBuiltinSkillName,
  isBuiltinSkillPath,
  listBuiltinSkills,
} from "@/lib/skills/builtin";
import { parseSkillMarkdown } from "@/lib/skills/global";
import { restoreEnv } from "../../helpers/env";

/**
 * The skills the app ships are read from its own directory, so what matters
 * here is which directory that is, what Pi finds in it, and that every skill
 * the build carries is one Pi will offer.
 */

const SKILL = [
  "---",
  "name: visuals",
  "description: How to put a chart in a chat message. Use when numbers read better drawn.",
  "---",
  "",
  "Draw a chart with a vega-lite fence.",
].join("\n");

let tempDir = "";
let shippedDir = "";
let originalSkillsDir: string | undefined;

beforeEach(async () => {
  originalSkillsDir = process.env.SAALE_SKILLS_DIR;
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "saale-builtin-"));
  shippedDir = path.join(tempDir, "skills");
  process.env.SAALE_SKILLS_DIR = shippedDir;
});

afterEach(async () => {
  restoreEnv("SAALE_SKILLS_DIR", originalSkillsDir);
  await fs.rm(tempDir, { recursive: true, force: true });
});

async function ship(name: string, content: string): Promise<string> {
  const file = path.join(shippedDir, name, "SKILL.md");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

describe("builtinSkillsDir", () => {
  it("takes the directory the deployment names", () => {
    expect(builtinSkillsDir()).toBe(shippedDir);
  });

  it("falls back to the skills beside the app", () => {
    delete process.env.SAALE_SKILLS_DIR;

    expect(builtinSkillsDir()).toBe(path.join(process.cwd(), "skills"));
  });

  it("ignores a blank setting, which is what an empty compose value sets", () => {
    process.env.SAALE_SKILLS_DIR = "  ";

    expect(builtinSkillsDir()).toBe(path.join(process.cwd(), "skills"));
  });
});

describe("listBuiltinSkills", () => {
  it("lists what Pi finds, marked as shipped", async () => {
    const file = await ship("visuals", SKILL);

    const skills = await listBuiltinSkills();

    expect(skills).toEqual([
      {
        name: "visuals",
        description: "How to put a chart in a chat message. Use when numbers read better drawn.",
        path: file,
        builtin: true,
      },
    ]);
  });

  it("leaves out a skill Pi refuses, and keeps the one it accepts", async () => {
    await ship("broken", ["---", "name: broken", "---", "", "No description above."].join("\n"));
    const file = await ship("visuals", SKILL);

    const skills = await listBuiltinSkills();

    expect(skills.map((skill) => skill.path)).toEqual([file]);
  });

  it("returns nothing when the app ships no skills", async () => {
    await expect(listBuiltinSkills()).resolves.toEqual([]);
  });
});

describe("isBuiltinSkillPath", () => {
  it("accepts a path inside the shipped directory", () => {
    expect(isBuiltinSkillPath(path.join(shippedDir, "visuals", "SKILL.md"))).toBe(true);
    expect(isBuiltinSkillPath(shippedDir)).toBe(true);
  });

  it("refuses a sibling directory that only shares the prefix", () => {
    expect(isBuiltinSkillPath(`${shippedDir}-other/SKILL.md`)).toBe(false);
    expect(isBuiltinSkillPath("/etc/passwd")).toBe(false);
  });
});

describe("isBuiltinSkillName", () => {
  it("knows a name the app ships", async () => {
    await ship("visuals", SKILL);

    await expect(isBuiltinSkillName("visuals")).resolves.toBe(true);
    await expect(isBuiltinSkillName("sofa")).resolves.toBe(false);
  });
});

describe("the skills this checkout ships", () => {
  it("gives every SKILL.md a frontmatter Saale's own install would accept", async () => {
    const dir = path.join(process.cwd(), "skills");
    const stats = await fs.stat(dir).catch((err: unknown) => {
      if (isMissing(err)) return null;
      throw err;
    });
    // A checkout with no shipped skills has nothing to check.
    if (!stats) return;

    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name, "SKILL.md"));

    for (const file of files) {
      const markdown = await fs.readFile(file, "utf8");
      expect(
        parseSkillMarkdown(markdown),
        `${path.relative(process.cwd(), file)} is not a skill Pi will offer`,
      ).toMatchObject({ ok: true });
    }
  });
});

function isMissing(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}
