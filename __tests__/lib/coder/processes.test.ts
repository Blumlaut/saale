import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listChatIdsCommand, stopProcessesCommand } from "@/lib/coder/processes";

const run = promisify(execFile);

/**
 * The teardown sweep, run for real against real processes.
 *
 * `kill` is a shell builtin, so it cannot be stubbed; the pids in the fake
 * `/proc` are pids of `sleep` processes this test started. What the sweep must
 * get right is which of them it picks: a dev server whose command line never
 * names the worktree is still the worktree's, and one in the project's own
 * checkout is not.
 */

const children: ChildProcess[] = [];

/** The chat every sweep in this file is for. */
const CHAT_ID = "chat-1";

let root: string;
let procRoot: string;
let worktree: string;
let elsewhere: string;

function spawnSleep(): number {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  children.push(child);
  return child.pid as number;
}

async function observe(pid: number, cwd: string): Promise<void> {
  const dir = path.join(procRoot, String(pid));
  await fs.mkdir(dir, { recursive: true });
  await fs.symlink(cwd, path.join(dir, "cwd"));
}

/** The command line a process was started with, as the kernel keeps it. */
async function cmdline(pid: number, args: string[]): Promise<void> {
  const dir = path.join(procRoot, String(pid));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "cmdline"), `${args.join("\0")}\0`);
}

/** The environment a process was started with, as the kernel keeps it. */
async function environ(pid: number, vars: Record<string, string>): Promise<void> {
  const dir = path.join(procRoot, String(pid));
  await fs.mkdir(dir, { recursive: true });
  const entries = Object.entries(vars).map(([name, value]) => `${name}=${value}`);
  await fs.writeFile(path.join(dir, "environ"), `${entries.join("\0")}\0`);
}

/**
 * Wait for libuv to reap the children the sweep just killed.
 *
 * The sweep's `kill` has landed by the time it returns, so the only thing left
 * is the exit event, which arrives within a tick of the signal.
 */
async function settled(...pids: number[]): Promise<void> {
  await Promise.all(
    pids.map((pid) => {
      const child = children.find((candidate) => candidate.pid === pid);
      if (!child || child.signalCode !== null || child.exitCode !== null) return;
      return new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }),
  );
}

/** The signal that took the process down, or null while it is still running. */
function exitSignal(pid: number): string | null {
  const child = children.find((candidate) => candidate.pid === pid);
  if (!child) return null;
  if (child.signalCode !== null) return child.signalCode;
  if (child.exitCode !== null) return "exited";
  return null;
}

async function runSweep(
  target: { ownCheckout?: string | null } = { ownCheckout: worktree },
): Promise<{ code: number }> {
  const command = stopProcessesCommand({ chatId: CHAT_ID, ...target }, procRoot);
  try {
    await run("bash", ["-c", command], { cwd: root, timeout: 10_000 });
    return { code: 0 };
  } catch (err) {
    return { code: (err as { code?: number }).code ?? 1 };
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "saale-sweep-"));
  procRoot = path.join(root, "proc");
  worktree = path.join(root, "workspaces", "user-x", "worktrees", "saale", "c-1");
  elsewhere = path.join(root, "workspaces", "user-x", "projects", "saale");

  await fs.mkdir(procRoot, { recursive: true });
  await fs.mkdir(path.join(worktree, "apps", "web"), { recursive: true });
  await fs.mkdir(elsewhere, { recursive: true });
});

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await fs.rm(root, { recursive: true, force: true });
});

describe("the worktree sweep", () => {
  it("kills what runs in the worktree and leaves the rest alone", async () => {
    const inRoot = spawnSleep();
    const inSubdirectory = spawnSleep();
    const inProject = spawnSleep();
    const inAnotherWorktree = spawnSleep();

    await observe(inRoot, worktree);
    await observe(inSubdirectory, path.join(worktree, "apps", "web"));
    await observe(inProject, elsewhere);
    await observe(inAnotherWorktree, path.join(root, "worktrees", "saale", "c-1"));

    await runSweep();
    await settled(inRoot, inSubdirectory);

    expect(exitSignal(inRoot)).toBe("SIGKILL");
    expect(exitSignal(inSubdirectory)).toBe("SIGKILL");
    expect(exitSignal(inProject)).toBeNull();
    expect(exitSignal(inAnotherWorktree)).toBeNull();
  });

  it("kills what names the checkout on its command line, with no cwd to read", async () => {
    const named = spawnSleep();
    const dir = path.join(procRoot, String(named));
    await fs.mkdir(dir, { recursive: true });
    await fs.symlink(path.join(root, "gone"), path.join(dir, "cwd"));
    await cmdline(named, ["node", "vite", "--root", worktree]);

    const result = await runSweep();
    await settled(named);

    expect(result.code).toBe(0);
    expect(exitSignal(named)).toBe("SIGKILL");
  });

  it("kills what ran in a checkout that is already gone", async () => {
    const wasRoot = spawnSleep();
    const wasBelow = spawnSleep();
    const sibling = spawnSleep();

    // A process whose directory was removed keeps its deleted path as its cwd.
    await observe(wasRoot, `${worktree} (deleted)`);
    await observe(wasBelow, `${path.join(worktree, "apps", "web")} (deleted)`);
    await observe(sibling, `${worktree}-old (deleted)`);

    await runSweep();
    await settled(wasRoot, wasBelow);

    expect(exitSignal(wasRoot)).toBe("SIGKILL");
    expect(exitSignal(wasBelow)).toBe("SIGKILL");
    expect(exitSignal(sibling)).toBeNull();
  });

  it("finishes cleanly with nothing to stop", async () => {
    const result = await runSweep();

    expect(result.code).toBe(0);
  });

  it("does not take its own shell down over the checkout it names", async () => {
    // The script is one process's argument, so a pass that matches command
    // lines against the whole kernel would find this shell itself.
    const command = stopProcessesCommand({ chatId: CHAT_ID, ownCheckout: worktree });
    const result = await run("bash", ["-c", command], { cwd: root, timeout: 30_000 });

    expect(result.stderr).toBe("");
  }, 30_000);
});

describe("the chat sweep", () => {
  it("kills what the chat started outside its checkout", async () => {
    const moved = spawnSleep();
    const otherChat = spawnSleep();
    const noEnvironment = spawnSleep();

    await environ(moved, { SAALE_CHAT_ID: CHAT_ID, HOME: "/w" });
    await environ(otherChat, { SAALE_CHAT_ID: "chat-2" });
    await observe(noEnvironment, elsewhere);

    // A checkout shared by several chats is swept by chat id alone.
    await runSweep({ ownCheckout: null });
    await settled(moved);

    expect(exitSignal(moved)).toBe("SIGKILL");
    expect(exitSignal(otherChat)).toBeNull();
    expect(exitSignal(noEnvironment)).toBeNull();
  });

  it("reads the id as a whole entry, not as a prefix of another", async () => {
    const longerId = spawnSleep();
    const shorterId = spawnSleep();

    await environ(longerId, { SAALE_CHAT_ID: `${CHAT_ID}9` });
    await environ(shorterId, { SAALE_CHAT_ID: CHAT_ID });

    await runSweep({ ownCheckout: null });
    await settled(shorterId);

    expect(exitSignal(longerId)).toBeNull();
    expect(exitSignal(shorterId)).toBe("SIGKILL");
  });

  it("lists every process that carries an id, and no other", async () => {
    await environ(4100, { SAALE_CHAT_ID: "chat-a", HOME: "/w" });
    await environ(4101, { SAALE_CHAT_ID: "chat-b" });
    await observe(4102, elsewhere);

    const { stdout } = await run("bash", ["-c", listChatIdsCommand(procRoot)], {
      timeout: 10_000,
    });

    expect(stdout.split("\n").filter(Boolean).sort()).toEqual(["chat-a", "chat-b"]);
  });
});
