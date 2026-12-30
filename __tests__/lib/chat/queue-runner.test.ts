import { describe, it, expect, vi } from "vitest";
import { createChatQueueRunner } from "@/lib/chat/queue-runner";

/**
 * One pass per queue.
 *
 * Next builds a server module into a bundle per route, so the archive runner
 * exists as more than one copy in one process. Two copies each starting a pass
 * would work the same marked chat at once: one removing the checkout while the
 * other reads it and refuses the files that removal already deleted.
 */

describe("createChatQueueRunner", () => {
  it("joins a pass another copy of the runner started", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = vi.fn(async () => {
      await gate;
    });
    const second = vi.fn(async () => {});

    const one = createChatQueueRunner("queue-shared", first);
    const other = createChatQueueRunner("queue-shared", second);

    const pass = one.run();
    const joined = other.run();

    expect(joined).toBe(pass);
    expect(second).not.toHaveBeenCalled();

    release();
    await joined;

    // The pass is over, so the next request starts a fresh one.
    await other.run();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("runs one pass for each queue", async () => {
    const archives = vi.fn(async () => {});
    const deletes = vi.fn(async () => {});

    await createChatQueueRunner("queue-archives", archives).run();
    await createChatQueueRunner("queue-deletes", deletes).run();

    expect(archives).toHaveBeenCalledTimes(1);
    expect(deletes).toHaveBeenCalledTimes(1);
  });

  it("starts again after a pass that threw", async () => {
    const drain = vi.fn(async () => {});
    drain.mockRejectedValueOnce(new Error("git is not there"));
    const runner = createChatQueueRunner("queue-failing", drain);

    await expect(runner.run()).rejects.toThrow(/git is not there/);
    await runner.run();

    expect(drain).toHaveBeenCalledTimes(2);
  });
});
