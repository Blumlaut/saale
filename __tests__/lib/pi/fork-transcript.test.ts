import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ForkPointMissingError, forkTranscript } from "@/lib/pi/fork-transcript";

/**
 * Forking a chat's transcript.
 *
 * The agent's context comes from its own JSONL file, so a forked chat only
 * continues the conversation if its directory holds the branch up to the answer
 * the user picked. The cut has to end a turn: a tool call left without its
 * result is a request the provider rejects.
 */

let root: string;
let sourceDir: string;
let targetDir: string;

const header = (id: string, cwd: string) => ({
  type: "session",
  version: 3,
  id,
  timestamp: "2026-01-01T00:00:00.000Z",
  cwd,
});

const userEntry = (id: string, parentId: string | null, text: string) => ({
  type: "message",
  id,
  parentId,
  timestamp: "2026-01-01T00:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text }], timestamp: 0 },
});

const assistantEntry = (id: string, parentId: string, content: unknown[]) => ({
  type: "message",
  id,
  parentId,
  timestamp: "2026-01-01T00:00:00.000Z",
  message: { role: "assistant", content, timestamp: 0 },
});

const toolResultEntry = (id: string, parentId: string, toolCallId: string) => ({
  type: "message",
  id,
  parentId,
  timestamp: "2026-01-01T00:00:00.000Z",
  message: {
    role: "toolResult",
    toolCallId,
    toolName: "read",
    content: [{ type: "text", text: "file contents" }],
    isError: false,
    timestamp: 0,
  },
});

/** Write a source transcript as the file Pi would have written. */
async function writeSource(entries: unknown[]): Promise<void> {
  const lines = entries.map((entry) => JSON.stringify(entry)).join("\n");
  await fs.writeFile(path.join(sourceDir, `2026-01-01T00-00-00-000Z_source.jsonl`), `${lines}\n`);
}

/** Two exchanges: a turn that ran a tool, then a turn that only spoke. */
async function twoTurns(): Promise<void> {
  await writeSource([
    header("source", sourceDir),
    userEntry("u1", null, "ALPHA"),
    assistantEntry("a1", "u1", [
      { type: "text", text: "reading" },
      { type: "toolCall", id: "call-1", name: "read", arguments: {} },
    ]),
    toolResultEntry("t1", "a1", "call-1"),
    userEntry("u2", "t1", "BETA"),
    assistantEntry("a2", "u2", [{ type: "text", text: "the answer" }]),
  ]);
}

/** The entries a forked transcript file holds. */
async function forkedEntries(): Promise<Array<{ id: string }>> {
  const file = await forkTranscript({
    sourceDir,
    targetDir,
    turns: [
      { content: "reading", toolCallIds: ["call-1"] },
      { content: "the answer", toolCallIds: [] },
    ],
    forkIndex: 0,
  });
  expect(file).toBeTruthy();
  const manager = SessionManager.open(file!);
  return manager.getBranch() as Array<{ id: string }>;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "saale-fork-"));
  sourceDir = path.join(root, "source");
  targetDir = path.join(root, "target");
  await fs.mkdir(sourceDir, { recursive: true });
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("forkTranscript", () => {
  it("writes the branch up to the end of the chosen turn", async () => {
    await twoTurns();

    const entries = await forkedEntries();

    // the tool result travels with the call that produced it, and BETA is gone
    expect(entries.map((entry) => entry.id)).toEqual(["u1", "a1", "t1"]);
  });

  it("resumes the way the new chat's agent will find it", async () => {
    await twoTurns();

    const file = await forkTranscript({
      sourceDir,
      targetDir,
      turns: [{ content: "reading", toolCallIds: ["call-1"] }],
      forkIndex: 0,
    });

    // Saale's own sessions are opened with the chat's directory as both cwd and
    // store. Pi skips a file whose header names another cwd, so the fork's
    // header has to name its own directory or the agent starts from nothing.
    const resumed = SessionManager.continueRecent(targetDir, targetDir);
    expect(resumed.getSessionFile()).toBe(file);
    expect(resumed.getBranch().map((entry) => entry.id)).toEqual(["u1", "a1", "t1"]);
  });

  it("writes into the target directory", async () => {
    await twoTurns();

    const file = await forkTranscript({
      sourceDir,
      targetDir,
      turns: [{ content: "reading", toolCallIds: ["call-1"] }],
      forkIndex: 0,
    });

    expect(path.dirname(file!)).toBe(targetDir);
  });

  it("keeps the whole history when the fork ends on the last turn", async () => {
    await twoTurns();

    const file = await forkTranscript({
      sourceDir,
      targetDir,
      turns: [
        { content: "reading", toolCallIds: ["call-1"] },
        { content: "the answer", toolCallIds: [] },
      ],
      forkIndex: 1,
    });

    const entries = SessionManager.open(file!)
      .getBranch()
      .map((entry) => entry.id);
    expect(entries).toEqual(["u1", "a1", "t1", "u2", "a2"]);
  });

  it("finds a turn by its tool calls when its text was rewritten", async () => {
    await twoTurns();

    // an edited answer keeps its tool calls but not the words the transcript saved
    const file = await forkTranscript({
      sourceDir,
      targetDir,
      turns: [{ content: "reading, rewritten by the user", toolCallIds: ["call-1"] }],
      forkIndex: 0,
    });

    const entries = SessionManager.open(file!)
      .getBranch()
      .map((entry) => entry.id);
    expect(entries).toEqual(["u1", "a1", "t1"]);
  });

  it("pairs a turn without tool calls by its text", async () => {
    await writeSource([
      header("source", sourceDir),
      userEntry("u1", null, "ALPHA"),
      assistantEntry("a1", "u1", [{ type: "text", text: "the answer" }]),
      userEntry("u2", "a1", "BETA"),
      assistantEntry("a2", "u2", [{ type: "text", text: "another" }]),
    ]);

    const file = await forkTranscript({
      sourceDir,
      targetDir,
      turns: [{ content: "the answer", toolCallIds: [] }],
      forkIndex: 0,
    });

    const entries = SessionManager.open(file!)
      .getBranch()
      .map((entry) => entry.id);
    expect(entries).toEqual(["u1", "a1"]);
  });

  it("returns null when the chat has no transcript on disk", async () => {
    await expect(
      forkTranscript({
        sourceDir: path.join(root, "missing"),
        targetDir,
        turns: [{ content: "the answer", toolCallIds: [] }],
        forkIndex: 0,
      }),
    ).resolves.toBeNull();
  });

  it("throws when the turn it was asked to end on is not in the transcript", async () => {
    await twoTurns();

    await expect(
      forkTranscript({
        sourceDir,
        targetDir,
        turns: [{ content: "a turn the transcript never saw", toolCallIds: ["call-9"] }],
        forkIndex: 0,
      }),
    ).rejects.toBeInstanceOf(ForkPointMissingError);
  });
});
