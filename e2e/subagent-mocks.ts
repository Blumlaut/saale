import type { Page } from "@playwright/test";

/**
 * The subagents a stubbed chat reports.
 *
 * Both specs that show a child list read it from the same endpoint, so the
 * fixture and the route live here once. `projectId` decides the page a child
 * lives at, which is the one thing the two callers differ on.
 */

export interface SubagentFixture {
  id: string;
  name: string;
  title: string;
  role: string;
  roleLabel: string;
  status: "running" | "waiting" | "idle";
  activeToolName: string | null;
  messageCount: number;
  lastActivityAt: string;
  href: string;
}

/** A running scout and a worker sitting on an approval card. */
export function subagentFixtures(
  projectId: string | null,
  lastActivityAt = "2026-01-01T00:05:00.000Z",
): SubagentFixture[] {
  const href = (id: string) =>
    projectId ? `/dashboard/coder/${projectId}/${id}` : `/dashboard/chat/${id}`;

  return [
    {
      id: "e2e-child-a",
      name: "Swift Otter",
      title: "Check the lock order",
      role: "scout",
      roleLabel: "Scout",
      status: "running",
      activeToolName: "bash",
      messageCount: 4,
      lastActivityAt,
      href: href("e2e-child-a"),
    },
    {
      id: "e2e-child-b",
      name: "Clever Bison",
      title: "Run the test suite",
      role: "worker",
      roleLabel: "Worker",
      status: "waiting",
      activeToolName: "bash",
      messageCount: 7,
      lastActivityAt,
      href: href("e2e-child-b"),
    },
  ];
}

/** Answer a chat's subagent list with the fixture above. */
export async function mockSubagents(
  page: Page,
  sessionId: string,
  subagents: SubagentFixture[],
): Promise<void> {
  await page.route(new RegExp(`/api/chat/sessions/${sessionId}/subagents$`), (route) =>
    route.fulfill({ json: { subagents } }),
  );
}
