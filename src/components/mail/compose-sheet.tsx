"use client";

import { useEffect } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { EmailComposeForm } from "@/components/mail/email-compose-form";
import { useEmailCompose } from "@/hooks/use-email-compose";
import type { MailDraft } from "@/types/mail";

interface ComposeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A draft to finish, loaded from the account's Drafts folder. */
  draft?: MailDraft | null;
  /** Called after a draft or a send landed, so the mailbox can refresh. */
  onChanged?: () => void;
}

export function ComposeSheet({ open, onOpenChange, draft, onChanged }: ComposeSheetProps) {
  const { formProps, dirty, loadAccounts, reset, send, saveDraft, applyDraft } = useEmailCompose();

  useEffect(() => {
    if (!open) return;
    void loadAccounts();
    if (draft) applyDraft(draft);
    // A fresh sheet starts empty; the draft it was opened with is applied once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id, loadAccounts, applyDraft]);

  /**
   * Closing the sheet keeps what was typed in the account's Drafts folder, the
   * way every other mail client does it. An untouched form stores nothing.
   */
  const close = async () => {
    if (dirty && (await saveDraft())) onChanged?.();
    reset();
    onOpenChange(false);
  };

  const handleSend = async () => {
    if (!(await send()).ok) return;
    onChanged?.();
    reset();
    onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void close())}>
      <SheetContent className="flex w-full flex-col overflow-hidden p-0 sm:w-[560px] sm:max-w-none">
        <EmailComposeForm
          {...formProps}
          onSend={handleSend}
          onSaveDraft={async () => {
            if (await saveDraft()) onChanged?.();
          }}
          onDiscard={() => {
            reset();
            onOpenChange(false);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
