"use client";

import { useCallback, useEffect } from "react";
import { Send } from "lucide-react";
import { useEmailCompose } from "@/hooks/use-email-compose";
import { useAiDraft } from "@/hooks/use-ai-draft";
import { MailComposerModal } from "./mail-composer-modal";
import { AiDraftControl } from "./ai-draft-control";
import type { MailDraft } from "@/types/mail";

interface ComposeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A draft to finish, loaded from the account's Drafts folder. */
  draft?: MailDraft | null;
  /** Called after a draft or a send landed, so the mailbox can refresh. */
  onChanged?: () => void;
}

export function ComposeDialog({ open, onOpenChange, draft, onChanged }: ComposeDialogProps) {
  const { formProps, dirty, loadAccounts, reset, send, saveDraft, applyDraft, setBody, setError } =
    useEmailCompose();
  const { generating, generate } = useAiDraft(
    useCallback((text: string) => setBody(text), [setBody]),
    useCallback((message: string) => setError(message), [setError]),
  );

  useEffect(() => {
    if (!open) return;
    void loadAccounts();
    if (draft) applyDraft(draft);
    // A fresh dialog starts empty; the draft it was opened with is applied once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.id, loadAccounts, applyDraft]);

  /**
   * Closing keeps what was typed in the account's Drafts folder, the way every
   * other mail client does it. An untouched form stores nothing, and a save that
   * failed keeps the letter open with its error.
   */
  const close = async () => {
    if (dirty) {
      if (!(await saveDraft())) return;
      onChanged?.();
    }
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
    <MailComposerModal
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : void close())}
      title="Compose"
      icon={Send}
      {...formProps}
      onSend={handleSend}
      onSaveDraft={async () => {
        if (await saveDraft()) onChanged?.();
      }}
      onDiscard={() => {
        reset();
        onOpenChange(false);
      }}
      footerLeading={
        <AiDraftControl
          generating={generating}
          disabled={formProps.sending}
          onClick={() =>
            void generate({
              mode: "compose",
              subject: formProps.subject,
              to: formProps.to,
              // What was typed is what to say; it is replaced by the letter.
              intent: formProps.body,
            })
          }
        />
      }
    />
  );
}
