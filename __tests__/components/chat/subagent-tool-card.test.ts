import { describe, expect, it } from "vitest";
import { subagentDescriptor } from "@/components/chat/tool-descriptors/subagent";
import type { SubagentCardMeta } from "@/lib/chat/subagent-meta";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import type { ToolCallData } from "@/components/chat/types";

/** A finished call, with the metadata block the tool appends. */
function finishedCall(meta: SubagentCardMeta): ToolCallData {
  return {
    id: "tc-1",
    name: "subagent",
    args: { role: meta.role, task: "Check the lock order" },
    status: "completed",
    result: `${meta.roleLabel} "${meta.name}" replied:\n\n${meta.reply}\n${JSON.stringify({
      _saaleSubagentMeta: meta,
    })}`,
    error: undefined,
  };
}

function meta(overrides: Partial<SubagentCardMeta> = {}): SubagentCardMeta {
  return {
    type: "subagent",
    role: "scout",
    roleLabel: "Scout",
    sessionId: "child-1",
    name: "Brisk Otter",
    title: "Check the lock order",
    href: "/dashboard/coder/project-1/child-1",
    reply: "The lock is taken in startRun, then again in saveTurn.",
    ...overrides,
  };
}

describe("the subagent card", () => {
  it("falls back to the role when the call predates names", () => {
    const old = meta();
    delete (old as { name?: string }).name;

    const model = subagentDescriptor.describe(finishedCall(old));

    expect(model?.title).toBe("Scout subagent");
  });

  it("opens the child chat and keeps its report", () => {
    const model = subagentDescriptor.describe(finishedCall(meta()));

    expect(model?.title).toBe('Scout "Brisk Otter"');
    expect(model?.detail).toBe("Check the lock order");
    expect(model?.action).toEqual({
      href: "/dashboard/coder/project-1/child-1",
      label: "Open chat",
    });
    expect(model?.status).toEqual({ tone: "success", label: "done" });
    expect(model?.defaultOpen).toBe(true);
    expect(model?.blocks).toEqual([
      {
        kind: "text",
        text: "The lock is taken in startRun, then again in saveTurn.",
        clamp: true,
      },
    ]);
  });

  it("describes a call that has not reported yet from its arguments", () => {
    const model = subagentDescriptor.describe({
      id: "tc-2",
      name: "subagent",
      args: { role: "worker", task: "Fix the lock order" },
      status: "running",
      result: undefined,
      error: undefined,
    });

    expect(model?.title).toBe("Worker subagent");
    expect(model?.detail).toBe("Fix the lock order");
    expect(model?.status.tone).toBe("running");
  });

  it("links to a child that is still working", () => {
    const model = subagentDescriptor.describe({
      ...finishedCall(meta({ reply: "" })),
      status: "running",
    });

    expect(model?.status.tone).toBe("running");
    expect(model?.action).toEqual({
      href: "/dashboard/coder/project-1/child-1",
      label: "Open chat",
    });
    expect(model?.blocks?.[0]).toEqual({
      kind: "text",
      text: "Working. Open the child chat to watch it, or answer an approval it asks for.",
      tone: "muted",
      clamp: true,
    });
    // The line above is the whole card while it runs, so it starts open.
    expect(model?.defaultOpen).toBe(true);
  });

  it("titles a follow-up as one and keeps linking to the child", () => {
    const model = subagentDescriptor.describe({
      ...finishedCall(meta({ followUp: true })),
      name: "subagent_send",
    });

    expect(model?.title).toBe('Follow-up with Scout "Brisk Otter"');
    expect(model?.action).toEqual({
      href: "/dashboard/coder/project-1/child-1",
      label: "Open chat",
    });
  });

  it("describes a running follow-up from its arguments, naming the child by its id", () => {
    const model = subagentDescriptor.describe({
      id: "tc-4",
      name: "subagent_send",
      args: { sessionId: "child-1", message: "Check the lock order again" },
      status: "running",
      result: undefined,
      error: undefined,
    });

    expect(model?.title).toBe(`Follow-up with "${subagentNameFor("child-1")}"`);
    expect(model?.detail).toBe("Check the lock order again");
    expect(model?.status.tone).toBe("running");
  });

  it("leaves an unreadable call to the generic card", () => {
    expect(
      subagentDescriptor.describe({
        id: "tc-3",
        name: "subagent",
        args: { role: "oracle", task: "Say something" },
        status: "completed",
        result: "Oracle subagent failed.",
        error: undefined,
      }),
    ).toBeNull();
  });
});
