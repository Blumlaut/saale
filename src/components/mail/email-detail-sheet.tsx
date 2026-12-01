"use client";

import { Sheet, SheetContent } from "@/components/ui/sheet";
import { MailThreadView, type MailReaderHandlers } from "./mail-thread-view";
import type { EmailMessageDetail } from "./types";

interface EmailDetailSheetProps extends MailReaderHandlers {
  open: boolean;
  onClose: () => void;
  messages: EmailMessageDetail[] | null;
  loading: boolean;
}

/** The reading pane on a phone: the same conversation, in a sheet. */
export function EmailDetailSheet({
  open,
  onClose,
  messages,
  loading,
  allTags,
  onAddTag,
  onRemoveTag,
  onRefresh,
  onEditDraft,
  onSendDraft,
  sendingDraft,
}: EmailDetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="flex w-full flex-col overflow-hidden p-0 sm:max-w-md">
        <MailThreadView
          messages={messages ?? []}
          loading={loading}
          allTags={allTags}
          onAddTag={onAddTag}
          onRemoveTag={onRemoveTag}
          onRefresh={onRefresh}
          onEditDraft={onEditDraft}
          onSendDraft={onSendDraft}
          sendingDraft={sendingDraft}
        />
      </SheetContent>
    </Sheet>
  );
}
