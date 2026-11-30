import { describe, expect, it } from "vitest";

import { unseenSubagentIds } from "@/lib/chat/subagent-meta";

/**
 * A live turn re-renders its rows on every token, so the scan that tells the
 * chat lists about a new child has to answer "what is new" rather than "what is
 * here".
 */

/** A stored result the way the subagent tool writes one. */
function subagentResult(sessionId: string): string {
  return `Scout is working.\n${JSON.stringify({
    _saaleSubagentMeta: {
      type: "subagent",
      role: "scout",
      roleLabel: "Scout",
      sessionId,
      title: "Check the lock order",
      href: `/dashboard/chat/${sessionId}`,
      reply: "",
    },
  })}`;
}

describe("unseenSubagentIds", () => {
  it("reports every child of a transcript in the order the calls ran", () => {
    const messages = [
      { toolCalls: [{ result: subagentResult("child-1") }] },
      { toolCalls: [{ result: subagentResult("child-2") }, { result: subagentResult("child-1") }] },
    ];

    expect(unseenSubagentIds(messages, new Set())).toEqual(["child-1", "child-2"]);
  });

  it("says nothing about a child it has already announced", () => {
    const messages = [{ toolCalls: [{ result: subagentResult("child-1") }] }];

    expect(unseenSubagentIds(messages, new Set(["child-1"]))).toEqual([]);
  });

  it("ignores calls that started nothing", () => {
    const messages = [
      {},
      { toolCalls: undefined },
      { toolCalls: [{ result: undefined }, { result: "" }, { result: "bash exited 0" }] },
      // Another tool's own block is not a child chat either.
      {
        toolCalls: [
          { result: `${JSON.stringify({ _saaleImageMeta: { path: "generated/a.png" } })}` },
        ],
      },
    ];

    expect(unseenSubagentIds(messages, new Set())).toEqual([]);
  });
});
