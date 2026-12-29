import { describe, it, expect } from "vitest";
import { buildCoderSystemPrompt } from "@/lib/pi/coder-prompt";

/**
 * The coder prompt carries the git rules the panel's bookkeeping depends on,
 * and it describes exactly the tools the coder tool config enables. Callers
 * pass that config explicitly (its defaults are the coder ones), so these cases
 * never lean on a wake-up default.
 */

describe("buildCoderSystemPrompt git rules", () => {
  const prompt = buildCoderSystemPrompt({ toolConfig: { terminal: true } });

  it("says the worktree is the whole filesystem authority", () => {
    expect(prompt).toContain("one git worktree");
    expect(prompt).toContain("Every path outside it is out of bounds");
  });

  it("carries the commit rules", () => {
    expect(prompt).toContain("Commit as work lands, in small commits");
    expect(prompt).toContain("shorter than 50 characters");
    expect(prompt).toContain("No attribution trailers");
    expect(prompt).toContain("Run the project's own checks");
  });

  it("asks for the instance's trailer once it has one", () => {
    const withAttribution = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      attribution: "Co-Authored-By: Saale (deepseek-v4.1-flash)",
    });
    expect(withAttribution).toContain(
      "after a blank line: `Co-Authored-By: Saale (deepseek-v4.1-flash)`",
    );
    expect(withAttribution).toContain("Write it exactly as it appears here");
    expect(withAttribution).not.toContain("the shell expand");
    expect(withAttribution).not.toContain("No attribution trailers");
  });

  it("forbids force, unsolicited pushes and history rewrites", () => {
    expect(prompt).toContain("Never pass `--force`");
    expect(prompt).toContain("Never push unless the user asks");
    expect(prompt).toContain("Only this worktree's branch is yours to change");
    expect(prompt).toContain("Never rewrite history that exists on a remote");
  });

  it("tells the agent how a dev server becomes visible, and what blocks it", () => {
    expect(prompt).toContain("Ports panel");
    expect(prompt).toContain("Bind the server to `0.0.0.0`");
    expect(prompt).toContain("server.allowedHosts");
  });

  it("names the preview wildcard an app has to allow, once the domain is known", () => {
    const withDomain = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      previewDomain: "preview.example.com",
    });
    expect(withDomain).toContain("`https://*.preview.example.com`");
    expect(withDomain).toContain("trustedOrigins");
    expect(withDomain).toContain("CSRF_TRUSTED_ORIGINS");
    expect(withDomain).toContain("config.hosts");

    // No domain means no preview, so the rule would name nothing.
    expect(prompt).not.toContain("trustedOrigins");
  });

  it("asks for a report of what changed, what is committed, what is dirty", () => {
    expect(prompt).toContain("what you changed");
    expect(prompt).toContain("what you committed");
    expect(prompt).toContain("what is still uncommitted");
  });

  it("omits third-party rules for an unshared project", () => {
    expect(prompt).not.toContain("Third-party project members:");
    expect(prompt).not.toContain("Do not mention or acknowledge the note");
  });

  it("keeps shared project member messages inside the folder without acknowledging the note", () => {
    const shared = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sharedProject: true,
    });
    expect(shared).toContain("Third-party project members:");
    expect(shared).toContain("keep all file and data access inside the project folder");
    expect(shared).toContain("Do not mention or acknowledge the note");
  });
});

describe("buildCoderSystemPrompt for a shared checkout", () => {
  const prompt = buildCoderSystemPrompt({ toolConfig: { terminal: true }, checkout: "repo" });

  it("describes the checkout every chat of the project runs in", () => {
    expect(prompt).toContain("which every chat of that project runs in");
    expect(prompt).toContain("Every path outside it is out of bounds");
  });

  it("leaves the shared branch alone", () => {
    expect(prompt).toContain("leave its branch alone");
    expect(prompt).not.toContain("Only this worktree's branch");
  });

  it("still reports against the checkout it worked in", () => {
    expect(prompt).toContain("what is still uncommitted in the checkout");
  });
});

describe("buildCoderSystemPrompt for a documents project", () => {
  const prompt = buildCoderSystemPrompt({ toolConfig: { terminal: true }, documents: true });

  it("describes a folder of files instead of a checkout", () => {
    expect(prompt).toContain("Saale's writing agent");
    expect(prompt).toContain("folder of one documents project");
    expect(prompt).not.toContain("Saale's coding agent");
  });

  it("keeps the agent from building an app around the documents", () => {
    expect(prompt).toContain("Do not build an application around them");
    expect(prompt).toContain("no dev server");
    expect(prompt).not.toContain("Ports panel");
    expect(prompt).not.toContain("Bind the server to `0.0.0.0`");
  });

  it("sends it to no checks a documents folder does not have", () => {
    expect(prompt).toContain("Commit as work lands");
    expect(prompt).not.toContain("Run the project's own checks");
    expect(prompt).toContain("Never pass `--force`");
  });

  it("leaves the folder's branch alone, since every chat writes in it", () => {
    expect(prompt).toContain("Every chat of this project writes in the same folder");
    expect(prompt).not.toContain("Only this worktree's branch");
  });

  it("reports the files it touched", () => {
    expect(prompt).toContain("naming the files you wrote or changed");
    expect(prompt).toContain("what is still uncommitted in the folder");
    expect(prompt).not.toContain("in the worktree.");
  });
});

describe("buildCoderSystemPrompt capability sections", () => {
  it("describes the terminal contract only while that category is on", () => {
    const on = buildCoderSystemPrompt({ toolConfig: { terminal: true } });
    expect(on).toContain("A Terminal runs commands");
    expect(on).toContain("`read` rather than cat/sed");

    const off = buildCoderSystemPrompt({ toolConfig: { terminal: false } });
    expect(off).not.toContain("A Terminal runs commands");
    expect(off).not.toContain("`read` rather than cat/sed");
  });

  it("drops every other disabled category's section too", () => {
    const off = buildCoderSystemPrompt({ toolConfig: { memory: false, infra: false } });
    expect(off).not.toContain("persistent memory system");
    expect(off).not.toContain("Infrastructure notes");
    // The codemode guidance survives: it is about the route to any tool.
    expect(off).toContain("Tool use:");

    const on = buildCoderSystemPrompt({ toolConfig: { memory: true, infra: true } });
    expect(on).toContain("persistent memory system");
    expect(on).toContain("Infrastructure notes");
  });

  it("describes the same sections a chat does for the same config", () => {
    const config = { terminal: true, memory: true, telegram: true, watchers: true };
    const prompt = buildCoderSystemPrompt({ toolConfig: config });
    expect(prompt).toContain("`telegram_send`");
    expect(prompt).toContain("`automation_create`");

    // `telegram` sits at its registry default when the config omits it, so turn
    // it off explicitly to see the section go.
    const quiet = buildCoderSystemPrompt({
      toolConfig: { terminal: true, watchers: true, telegram: false },
    });
    expect(quiet).not.toContain("`telegram_send`");
    expect(quiet).not.toContain('deliver: "silent"');
  });
});

describe("buildCoderSystemPrompt sandbox variables", () => {
  it("mentions GH_TOKEN only when the user has that variable", () => {
    const withToken = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sandboxEnvNames: ["GH_TOKEN"],
    });
    expect(withToken).toContain("`GH_TOKEN` is set in your environment");

    const without = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sandboxEnvNames: ["OPENAI_API_KEY"],
    });
    expect(without).not.toContain("`GH_TOKEN`");
    // The names still reach the terminal section, and only the names.
    expect(without).toContain("OPENAI_API_KEY");
    expect(without).toContain("Their values are not shown to you.");
  });

  it("keeps another variable's name out of the GH_TOKEN sentence", () => {
    const prompt = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sandboxEnvNames: ["OPENAI_API_KEY"],
    });
    expect(prompt).not.toContain("private repositories");
  });
});

describe("buildCoderSystemPrompt custom instructions", () => {
  it("appends them after the identity block", () => {
    const prompt = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      customInstructions: "Always use tabs.",
    });
    const identity = prompt.indexOf("You are Saale's coding agent");
    const custom = prompt.indexOf("Custom instructions:\nAlways use tabs.");
    expect(identity).toBeGreaterThanOrEqual(0);
    expect(custom).toBeGreaterThan(identity);
    // Before the git rules, which follow the user's own instructions.
    expect(custom).toBeLessThan(prompt.indexOf("Git:"));
  });

  it("skips an empty one", () => {
    expect(buildCoderSystemPrompt({ customInstructions: "  " })).not.toContain(
      "Custom instructions",
    );
    expect(buildCoderSystemPrompt({ customInstructions: null })).not.toContain(
      "Custom instructions",
    );
  });
});

/**
 * The app's token is Saale's, not the user's, and its ceiling is the installation.
 *
 * An agent that reads a refusal as a bug will retry, look for a credential of
 * its own, or try to log `gh` in — the two things that would put a wider
 * credential beside the one the command was given. So the boundary has to be in
 * the prompt, and the prompt has to say which credential is in play.
 */
describe("buildCoderSystemPrompt with the GitHub app", () => {
  const prompt = buildCoderSystemPrompt({ toolConfig: { terminal: true }, githubApp: true });

  it("says the commands are authenticated, and that a refusal is the boundary", () => {
    expect(prompt).toContain("`GH_TOKEN` is set for every command you run");
    expect(prompt).toContain("`git` and `gh` are authenticated");
    expect(prompt).toContain("A refusal from GitHub is a boundary");
  });

  it("warns off signing the CLI in and off printing the token", () => {
    expect(prompt).toContain("do not run `gh auth login`");
    expect(prompt).toContain("never print the token");
  });

  it("replaces the sentence about the user's own variable", () => {
    const withVariable = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sandboxEnvNames: ["GH_TOKEN"],
      githubApp: true,
    });
    expect(withVariable).not.toContain("`GH_TOKEN` is set in your environment");
    expect(withVariable).toContain("`GH_TOKEN` is set for every command");
  });

  it("names the visual blocks a coder chat can draw with", () => {
    // A coder chat answers in the same transcript, so the same two fences draw.
    expect(buildCoderSystemPrompt({ toolConfig: { terminal: true } })).toContain("`vega-lite`");
    expect(
      buildCoderSystemPrompt({ toolConfig: { terminal: true }, visualsSkill: false }),
    ).not.toContain("`vega-lite`");
  });

  it("stays out of the prompt without the app", () => {
    const without = buildCoderSystemPrompt({
      toolConfig: { terminal: true },
      sandboxEnvNames: ["GH_TOKEN"],
    });
    expect(without).not.toContain("not signed in");
    expect(without).not.toContain("A refusal from GitHub is a boundary");
  });
});
