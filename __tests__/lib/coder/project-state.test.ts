// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

/**
 * Attributing a port to a chat.
 *
 * A port is a chat's when the process behind it runs inside that chat's
 * checkout. The project's own checkout belongs to the project, and a process
 * outside both is another project's business.
 */

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { attributePorts } from "@/lib/coder/project-state";

// The sandbox reports where a process runs as an absolute path, so the roots
// the attribution compares against are absolute too.
const ROOT = "/workspaces/user-1";
const PROJECT_ROOT = `${ROOT}/projects/saale`;
const CHECKOUTS = [
  { chatId: "c-1", chatTitle: "Fix the nav", path: `${ROOT}/worktrees/saale/c-1` },
  { chatId: "c-2", chatTitle: "Report rows", path: `${ROOT}/worktrees/saale/c-2` },
];

function port(overrides: Partial<{ port: number; cwd: string | null; command: string }> = {}) {
  return {
    port: 3630,
    address: "0.0.0.0",
    loopback: false,
    pid: 42,
    command: "pnpm dev",
    cwd: `${ROOT}/worktrees/saale/c-1`,
    ...overrides,
  };
}

describe("attributePorts", () => {
  it("names the chat whose checkout is serving the port", () => {
    const [found] = attributePorts([port()], CHECKOUTS, "identity", PROJECT_ROOT);
    expect(found?.chatId).toBe("c-1");
    expect(found?.chatTitle).toBe("Fix the nav");
  });

  it("matches a process deep inside a checkout, not only at its root", () => {
    const [found] = attributePorts(
      [port({ cwd: `${ROOT}/worktrees/saale/c-2/apps/web` })],
      CHECKOUTS,
      "identity",
      PROJECT_ROOT,
    );
    expect(found?.chatId).toBe("c-2");
  });

  it("leaves the project's own checkout without a chat", () => {
    const [found] = attributePorts(
      [port({ cwd: PROJECT_ROOT })],
      CHECKOUTS,
      "identity",
      PROJECT_ROOT,
    );
    expect(found?.chatId).toBeNull();
    expect(found?.chatTitle).toBeNull();
  });

  it("drops a process that belongs to another project", () => {
    expect(
      attributePorts(
        [port({ cwd: `${ROOT}/projects/other` })],
        CHECKOUTS,
        "identity",
        PROJECT_ROOT,
      ),
    ).toEqual([]);
  });

  it("keeps the command, so the page can say what is listening", () => {
    const [found] = attributePorts(
      [port({ command: "pnpm worker:dev", port: 3001, cwd: PROJECT_ROOT })],
      CHECKOUTS,
      "identity",
      PROJECT_ROOT,
    );
    expect(found?.port).toBe(3001);
    expect(found?.command).toBe("pnpm worker:dev");
  });
});
