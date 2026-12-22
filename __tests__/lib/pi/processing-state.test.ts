import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAgentSystemPrompt,
  createAgentResourceLoader,
  createSystemPromptLoader,
} from "@/lib/pi/processing-state";
import { sessionWorkspace } from "@/lib/pi/project-context";
import { SESSION_ENV_NAMES } from "@/lib/sandbox/env-vars";
import { userIdentity } from "@/lib/sandbox/identity";
import { restoreEnv } from "../../helpers/env";

describe("buildAgentSystemPrompt", () => {
  it("returns default prompt with no options", () => {
    const prompt = buildAgentSystemPrompt({});
    expect(prompt).toContain("You are Saale");
    expect(prompt).toContain("Be concise and direct");
    expect(prompt).not.toContain("Custom instructions");
    // Terminal and memory default on, and the tools are resolved with those same
    // defaults  so the prompt must describe them without being asked.
    expect(prompt).toContain("A Terminal runs commands");
    expect(prompt).toContain("persistent memory system");
  });

  it("tells the model how to reach hidden tools", () => {
    // Pi's codemode section names the tools and carries the script mechanics;
    // the prompt has to say where to look for the rest.
    for (const config of [undefined, {}, { terminal: false, memory: false }]) {
      const prompt = buildAgentSystemPrompt(config ? { toolConfig: config } : {});
      expect(prompt).toContain("Tool use:");
      expect(prompt).toContain("`codemode` section");
      expect(prompt).toContain("api(");
    }
  });

  it("leaves codemode out of a session that has nothing behind it", () => {
    const prompt = buildAgentSystemPrompt({ codemodeTools: false });

    expect(prompt).not.toContain("Tool use:");
    expect(prompt).not.toContain("`codemode` section");
    // The tools the session does have are still described.
    expect(prompt).toContain("A Terminal runs commands");
  });

  it("names the variables Saale sets for a command", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { terminal: true } });
    for (const name of SESSION_ENV_NAMES) expect(prompt).toContain(name);
  });

  it("includes custom instructions when provided", () => {
    const prompt = buildAgentSystemPrompt({
      customInstructions: "Always respond in Spanish.",
    });
    expect(prompt).toContain("Custom instructions:\nAlways respond in Spanish.");
  });

  it("skips empty custom instructions", () => {
    const prompt = buildAgentSystemPrompt({ customInstructions: "   " });
    expect(prompt).not.toContain("Custom instructions");
  });

  it("skips null custom instructions", () => {
    const prompt = buildAgentSystemPrompt({ customInstructions: null });
    expect(prompt).not.toContain("Custom instructions");
  });

  it("includes terminal instruction when terminal tool is enabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { terminal: true } });
    expect(prompt).toContain("A Terminal runs commands");
    // The file-tool mechanics live in the `edit` tool description, so the
    // prompt only steers which tool does the job.
    expect(prompt).toContain("`read` rather than cat/sed");
  });

  it("skips terminal instruction when terminal tool is disabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { terminal: false } });
    expect(prompt).not.toContain("A Terminal runs commands");
  });

  it("includes terminal instruction by default", () => {
    // The chat stores a null toolConfig; the tools still default on, so the
    // capability block must appear rather than the model being left unaware of
    // `write`.
    expect(buildAgentSystemPrompt({ toolConfig: {} })).toContain("A Terminal runs commands");
    expect(buildAgentSystemPrompt({})).toContain("A Terminal runs commands");
  });

  it("includes terminal instruction for legacy files/bash keys", () => {
    expect(buildAgentSystemPrompt({ toolConfig: { files: true } })).toContain(
      "A Terminal runs commands",
    );
    expect(buildAgentSystemPrompt({ toolConfig: { bash: true } })).toContain(
      "A Terminal runs commands",
    );
  });

  it("includes memory instruction by default", () => {
    const prompt = buildAgentSystemPrompt({});
    expect(prompt).toContain("persistent memory system");
    // The model must know it can save, update and delete, not just search.
    expect(prompt).toContain("memory_create");
    expect(prompt).toContain("memory_update");
    expect(prompt).toContain("memory_delete");
  });

  it("skips memory instruction when explicitly disabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { memory: false } });
    expect(prompt).not.toContain("persistent memory system");
  });

  it("includes infrastructure notes instruction when infra tool is enabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { infra: true } });
    expect(prompt).toContain("Infrastructure notes:");
    // Read-first: notes are the source of truth, not a scratchpad.
    expect(prompt).toContain("read them");
    expect(prompt).toContain("infra_notes_list");
    // Record durable knowledge, and not every task earns a note. The writing
    // contract itself sits in the infra_notes_upsert description.
    expect(prompt).toContain("infra_notes_upsert");
    expect(prompt).toContain("not every task earns a note");
  });

  it("skips infrastructure instruction when infra tool is disabled", () => {
    expect(buildAgentSystemPrompt({ toolConfig: { infra: false } })).not.toContain(
      "Infrastructure notes:",
    );
  });

  it("includes infrastructure instruction by default", () => {
    // Every category defaults on; the prompt must not disagree with the tools.
    expect(buildAgentSystemPrompt({ toolConfig: {} })).toContain("Infrastructure notes:");
    expect(buildAgentSystemPrompt({})).toContain("Infrastructure notes:");
  });

  it("includes all sections when all tools enabled", () => {
    const prompt = buildAgentSystemPrompt({
      customInstructions: "Be friendly.",
      toolConfig: { terminal: true, memory: true, infra: true },
    });
    expect(prompt).toContain("You are Saale");
    expect(prompt).toContain("Custom instructions:\nBe friendly.");
    expect(prompt).toContain("A Terminal runs commands");
    expect(prompt).toContain("persistent memory system");
    expect(prompt).toContain("Infrastructure notes:");
  });

  it("tells the model it can reach the user when Telegram is enabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { telegram: true } });

    // The agent has to know outreach exists, or "remind me" becomes a promise
    // it cannot keep. The message rules live in the telegram_send description.
    expect(prompt).toContain("telegram_send");
    expect(prompt).toContain("only way to reach them after this conversation ends");
    // A chart the agent drew has a way onto the phone, so it does not share it
    // in the app and assume it arrived.
    expect(prompt).toContain("files");
  });

  it("skips the outreach instruction when Telegram is disabled", () => {
    expect(buildAgentSystemPrompt({ toolConfig: { telegram: false } })).not.toContain(
      "telegram_send",
    );
  });

  it("includes outreach and scheduling instructions by default", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: {} });

    expect(prompt).toContain("telegram_send");
    // Both categories default on, so the agent is told how to send something
    // later rather than only how to send it now.
    expect(prompt).toContain("automation_create");
  });

  it("omits the scheduling instruction when automations are disabled", () => {
    // Naming automation_create to a session without it would describe a tool
    // the model cannot call.
    const prompt = buildAgentSystemPrompt({ toolConfig: { telegram: true, watchers: false } });

    expect(prompt).toContain("telegram_send");
    expect(prompt).not.toContain("automation_create");
  });

  it("omits the scheduling instruction when Telegram is disabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { telegram: false, watchers: true } });

    expect(prompt).not.toContain('deliver: "silent"');
  });

  it("tells the model to hand long-running work to an automation", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { watchers: true } });

    // Otherwise it watches a build by spending a turn on every check.
    expect(prompt).toContain("Long-running work");
    expect(prompt).toContain("automation_create");
  });

  it("omits the automation instruction when automations are disabled", () => {
    const prompt = buildAgentSystemPrompt({ toolConfig: { watchers: false } });

    expect(prompt).not.toContain("Long-running work");
  });

  it("tells the model which fenced blocks the chat draws", () => {
    const prompt = buildAgentSystemPrompt({});

    // Nothing else in the prompt or Pi's skill listing says these fences render
    // as pictures, so a model that never reads it writes prose and a table.
    expect(prompt).toContain("`vega-lite`");
    expect(prompt).toContain("`mermaid`");
    expect(prompt).toContain("`visuals`");
  });

  it("leaves the visual blocks out when the app ships no such skill", () => {
    // An image built without the skill has nothing for the model to read, so
    // the prompt does not send it looking.
    const prompt = buildAgentSystemPrompt({ visualsSkill: false });

    expect(prompt).not.toContain("`vega-lite`");
    expect(prompt).not.toContain("`visuals`");
  });

  it("trims user custom instructions", () => {
    const prompt = buildAgentSystemPrompt({
      customInstructions: "  Be friendly.  ",
    });
    expect(prompt).toContain("Custom instructions:\nBe friendly.");
    expect(prompt).not.toContain("Custom instructions:\n  Be friendly.");
  });
});

describe("createSystemPromptLoader", () => {
  it("serves the given prompt verbatim with no file source", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saale-loader-"));
    const multiLine =
      "You are Saale, a personal AI assistant.\n\nGuidelines:\n- Be concise and direct.";
    const loader = await createSystemPromptLoader(multiLine, dir);

    expect(loader.getSystemPrompt()).toBe(multiLine);
    // Inline prompt  no file source, no append prompt
    expect(loader.getSystemPromptSource()).toBeUndefined();
    expect(loader.getAppendSystemPrompt()).toEqual([]);
  });

  it("disables discovery so the session prompt stays clean", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saale-loader-"));
    const loader = await createSystemPromptLoader("test prompt", dir);

    expect(loader.getSkills().skills).toEqual([]);
    expect(loader.getAgentsFiles().agentsFiles).toEqual([]);
    expect(loader.getPrompts().prompts).toEqual([]);
  });

  it("loads only Saale's own extensions, never the host's", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "saale-loader-"));
    const loader = await createSystemPromptLoader("test prompt", dir);

    // Saale's own three: codemode, the hook that keeps its provider traffic out
    // of pi's attribution, and the one that holds the prompt still. Discovery of
    // the host's Pi directory is off, so nothing from the machine can be loaded.
    const extensions = loader.getExtensions().extensions;
    expect(extensions).toHaveLength(3);
    expect(extensions.every((extension) => extension.path.includes("inline"))).toBe(true);
  });
});

describe("createAgentResourceLoader: workspace", () => {
  let volumeDir = "";
  let originalWorkspacesDir: string | undefined;
  let originalSkillsDir: string | undefined;

  beforeEach(async () => {
    originalWorkspacesDir = process.env.SANDBOX_WORKSPACES_DIR;
    originalSkillsDir = process.env.SAALE_SKILLS_DIR;
    volumeDir = fs.mkdtempSync(path.join(os.tmpdir(), "saale-loader-workspace-"));
    process.env.SANDBOX_WORKSPACES_DIR = volumeDir;
    // No shipped skills, so a test names every skill the loader may offer.
    process.env.SAALE_SKILLS_DIR = path.join(volumeDir, "no-builtin-skills");
  });

  afterEach(() => {
    restoreEnv("SANDBOX_WORKSPACES_DIR", originalWorkspacesDir);
    restoreEnv("SAALE_SKILLS_DIR", originalSkillsDir);
    fs.rmSync(volumeDir, { recursive: true, force: true });
  });

  it("reads the worktree's AGENTS.md and skills", async () => {
    const root = path.join(volumeDir, userIdentity("user-1"));
    const worktree = path.join(root, "worktrees/saale/c-1");
    fs.mkdirSync(path.join(worktree, ".pi/skills/release"), { recursive: true });
    fs.writeFileSync(path.join(worktree, "AGENTS.md"), "worktree rules");
    fs.writeFileSync(
      path.join(worktree, ".pi/skills/release/SKILL.md"),
      ["---", "name: release", "description: Cut a release", "---", "", "Steps."].join("\n"),
    );

    const loader = await createAgentResourceLoader({
      prompt: "test prompt",
      cwd: "/tmp/saale-loader-session",
      workspace: sessionWorkspace("user-1", worktree),
    });

    expect(loader.getAgentsFiles().agentsFiles).toEqual([
      { path: path.join(worktree, "AGENTS.md"), content: "worktree rules" },
    ]);
    expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["release"]);
  });

  it("offers an installed skill to a coder chat, which works outside the root", async () => {
    const root = path.join(volumeDir, userIdentity("user-1"));
    const worktree = path.join(root, "worktrees/saale/c-1");
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(path.join(root, ".agents/skills/sofa"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".agents/skills/sofa/SKILL.md"),
      ["---", "name: sofa", "description: Ask and answer on SOFA", "---", "", "Steps."].join("\n"),
    );

    const loader = await createAgentResourceLoader({
      prompt: "test prompt",
      cwd: "/tmp/saale-loader-session",
      workspace: sessionWorkspace("user-1", worktree),
    });

    expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["sofa"]);
  });

  it("offers a skill the app ships, which sits outside every workspace", async () => {
    const root = path.join(volumeDir, userIdentity("user-1"));
    const worktree = path.join(root, "worktrees/saale/c-1");
    fs.mkdirSync(worktree, { recursive: true });
    process.env.SAALE_SKILLS_DIR = path.join(volumeDir, "app-skills");
    fs.mkdirSync(path.join(volumeDir, "app-skills/visuals"), { recursive: true });
    fs.writeFileSync(
      path.join(volumeDir, "app-skills/visuals/SKILL.md"),
      ["---", "name: visuals", "description: Draw a chart", "---", "", "Steps."].join("\n"),
    );

    const loader = await createAgentResourceLoader({
      prompt: "test prompt",
      cwd: "/tmp/saale-loader-session",
      workspace: sessionWorkspace("user-1", worktree),
    });

    expect(loader.getSkills().skills.map((skill) => skill.name)).toEqual(["visuals"]);
  });

  it("reads no file from above the workspace root", async () => {
    const root = path.join(volumeDir, userIdentity("user-1"));
    const worktree = path.join(root, "worktrees/saale/c-1");
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(volumeDir, "AGENTS.md"), "the operator's rules");
    fs.writeFileSync(path.join(worktree, "AGENTS.md"), "the project's rules");

    const loader = await createAgentResourceLoader({
      prompt: "test prompt",
      cwd: "/tmp/saale-loader-session",
      workspace: sessionWorkspace("user-1", worktree),
    });

    expect(loader.getAgentsFiles().agentsFiles.map((file) => file.content)).toEqual([
      "the project's rules",
    ]);
  });
});
