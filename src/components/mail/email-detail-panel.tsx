"use client";

import { GlassPanel } from "@/components/ui/glass-panel";
import { Mail } from "lucide-react";
import { MailThreadView, type MailReaderHandlers } from "./mail-thread-view";
import type { EmailMessageDetail } from "./types";

interface EmailDetailPanelProps extends MailReaderHandlers {
  messages: EmailMessageDetail[] | null;
  loading: boolean;
}

/** The reading pane on a wide screen: the conversation that is open, if any. */
export function EmailDetailPanel({
  messages,
  loading,
  allTags,
  onAddTag,
  onRemoveTag,
  onRefresh,
  onEditDraft,
  onSendDraft,
  sendingDraft,
}: EmailDetailPanelProps) {
  const hasThread = Boolean(messages && messages.length > 0);

  return (
    <GlassPanel className="hidden min-h-0 flex-1 flex-col overflow-hidden border-0 md:flex">
      {hasThread || loading ? (
        <MailThreadView
          messages={messages ?? []}
          loading={loading && !hasThread}
          allTags={allTags}
          onAddTag={onAddTag}
          onRemoveTag={onRemoveTag}
          onRefresh={onRefresh}
          onEditDraft={onEditDraft}
          onSendDraft={onSendDraft}
          sendingDraft={sendingDraft}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <Mail className="text-muted-foreground/30 mx-auto mb-3 h-10 w-10" />
            <p className="text-muted-foreground text-sm">Select an email to read</p>
          </div>
        </div>
      )}
    </GlassPanel>
  );
}
