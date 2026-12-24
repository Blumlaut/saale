"use client";

import type { ReactNode } from "react";
import { Separator } from "@/components/ui/separator";
import { ContextDonut } from "@/components/session/context-donut";
import type { Message } from "@/components/chat/types";
import { formatRelativeDate } from "@/lib/format";
import type { TurnStats } from "@/lib/pi/turn-stats";

/**
 * The session at a glance: what its context holds, and what fires into it.
 *
 * The context block is a glance, not the card the composer's ring and a
 * response's timestamp open: the full numbers stay behind that detail view.
 * The automations are the same rows the header's radar opens, listed where a
 * reader goes to ask what a chat is doing on its own.
 */
export function SessionStatusTab({
  turns,
  messages,
  automations,
  automationsAction,
}: {
  /** The turns' stats, in order; the newest is the one the context block reads. */
  turns: ReadonlyArray<TurnStats | undefined>;
  /** The transcript, for one quiet line about how long the chat has run. */
  messages?: ReadonlyArray<Message>;
  /** The panel's automation rows. */
  automations: ReactNode;
  /** Where the section sends a reader who wants to change a binding. */
  automationsAction?: ReactNode;
}) {
  const reported = turns.some((turn) => turn !== undefined);
  const last = messages?.at(-1);
  const compactions = messages?.filter((message) => message.role === "compaction").length ?? 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <section className="px-3 py-3">
        <h3 className="console-label mb-2">Context</h3>
        {reported ? (
          <ContextDonut turns={turns} />
        ) : (
          <p className="text-muted-foreground text-xs">
            No turn has reported what it cost yet. Send a message to fill this in.
          </p>
        )}
        {messages && messages.length > 0 && last && (
          <p className="text-muted-foreground mt-3 text-xs">
            {messages.length} {messages.length === 1 ? "message" : "messages"} · Last active{" "}
            {formatRelativeDate(last.createdAt)}
            {compactions > 0 &&
              ` · Compacted ${compactions} ${compactions === 1 ? "time" : "times"}`}
          </p>
        )}
      </section>

      <Separator />

      <section className="pb-2">
        <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1">
          <h3 className="console-label">Automations</h3>
          {automationsAction}
        </div>
        <div className="px-1">{automations}</div>
      </section>
    </div>
  );
}
