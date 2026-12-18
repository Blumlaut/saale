import { Bot } from "lucide-react";
import { truncate } from "@/lib/format";
import { extractToolMeta } from "@/lib/chat/tool-meta";
import { resolveSubagentRole } from "@/lib/pi/subagent-roles";
import { subagentNameFor } from "@/lib/chat/subagent-names";
import type { SubagentCardMeta } from "@/lib/chat/subagent-meta";
import { toolStatus } from "../tool-status";
import type { ToolCardModel, ToolDescriptor } from "../tool-card-model";
import type { ToolCallData } from "../types";

/** Longest task line the card's header shows. */
const MAX_TASK = 90;

/** The card for a subagent call: which role ran, on what, and what it said. */
export const subagentDescriptor: ToolDescriptor = {
  names: ["subagent", "subagent_send"],
  describe(toolCall): ToolCardModel | null {
    const meta = extractToolMeta<SubagentCardMeta>(toolCall.result);
    if (meta?.type === "subagent") return finishedModel(toolCall, meta);
    return runningModel(toolCall);
  },
};

/** The card's heading: the role and the name, as far as this call knows them. */
function cardTitle(meta: SubagentCardMeta): string {
  const who = subagentLabel(meta);
  return meta.followUp ? `Follow-up with ${who}` : who;
}

function subagentLabel(meta: SubagentCardMeta): string {
  if (!meta.roleLabel) return meta.name ?? "Subagent";
  return meta.name ? `${meta.roleLabel} "${meta.name}"` : `${meta.roleLabel} subagent`;
}

/** A call whose child has reported: the card keeps the report, not the task. */
function finishedModel(toolCall: ToolCallData, meta: SubagentCardMeta): ToolCardModel {
  const reply = meta.reply.trim();

  return {
    icon: Bot,
    title: cardTitle(meta),
    ...(meta.title ? { detail: truncate(meta.title, MAX_TASK) } : {}),
    status: toolStatus(toolCall),
    action: { href: meta.href, label: "Open chat" },
    // A call with nothing to show yet still says what the child is doing.
    defaultOpen: true,
    blocks: reply
      ? [{ kind: "text", text: reply, clamp: true }]
      : [
          {
            kind: "text",
            text: meta.background
              ? "Working in the background. Its report arrives in this chat, so open the child to follow it now."
              : "Working. Open the child chat to watch it, or answer an approval it asks for.",
            tone: "muted",
            clamp: true,
          },
        ],
  };
}

/**
 * A call still running, or one that never got far enough to report.
 *
 * Read from the arguments, so the card says who is working and on what before
 * there is a result to show.
 */
function runningModel(toolCall: ToolCallData): ToolCardModel | null {
  const role = resolveSubagentRole(
    typeof toolCall.args.role === "string" ? toolCall.args.role : null,
  );
  if (!role) return runningSendModel(toolCall);

  const task = typeof toolCall.args.task === "string" ? toolCall.args.task : "";
  const detail = truncate(task.replace(/\s+/g, " ").trim(), MAX_TASK);

  return {
    icon: Bot,
    title: `${role.label} subagent`,
    ...(detail ? { detail } : {}),
    status: toolStatus(toolCall),
    blocks: [{ kind: "text", text: role.description, tone: "muted", clamp: true }],
  };
}

/** A follow-up whose result has not arrived yet: the child's name comes from its id. */
function runningSendModel(toolCall: ToolCallData): ToolCardModel | null {
  const sessionId = typeof toolCall.args.sessionId === "string" ? toolCall.args.sessionId : null;
  if (!sessionId) return null;

  const message = typeof toolCall.args.message === "string" ? toolCall.args.message : "";
  const detail = truncate(message.replace(/\s+/g, " ").trim(), MAX_TASK);

  return {
    icon: Bot,
    title: `Follow-up with "${subagentNameFor(sessionId)}"`,
    ...(detail ? { detail } : {}),
    status: toolStatus(toolCall),
    blocks: [{ kind: "text", text: "Sending the message.", tone: "muted", clamp: true }],
  };
}
