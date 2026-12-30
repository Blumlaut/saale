import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/coder/git", () => ({
  GitError: class FakeGitError extends Error {},
}));

/**
 * One writer per repo.
 *
 * Next builds a server module into a bundle per route, so the lock exists as
 * more than one copy in one process. A removal and a refusal check holding two
 * separate locks would run beside each other on one checkout, and the check
 * would report the files the removal is deleting.
 */

describe("withRepoLock", () => {
  it("holds one repo against a second copy of the module", async () => {
    vi.resetModules();
    const first = await import("@/lib/coder/lock");
    vi.resetModules();
    const second = await import("@/lib/coder/lock");
    expect(second.withRepoLock).not.toBe(first.withRepoLock);

    const order: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const one = first.withRepoLock("repo-shared", async () => {
      order.push("first:start");
      await gate;
      order.push("first:end");
    });
    const two = second.withRepoLock("repo-shared", async () => {
      order.push("second");
    });
    await Promise.resolve();
    release();
    await Promise.all([one, two]);

    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("lets two repos run beside each other", async () => {
    const { withRepoLock } = await import("@/lib/coder/lock");
    const order: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const one = withRepoLock("repo-a", async () => {
      await gate;
      order.push("a");
    });
    const two = withRepoLock("repo-b", async () => {
      order.push("b");
    });
    await Promise.resolve();
    await Promise.resolve();
    release();
    await Promise.all([one, two]);

    expect(order).toEqual(["b", "a"]);
  });
});
