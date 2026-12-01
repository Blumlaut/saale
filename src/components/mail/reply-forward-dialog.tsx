"use client";

import { useCallback, useEffect, useRef } from "react";
import { Forward, Reply, ReplyAll } from "lucide-react";
import { toast } from "sonner";
import { parseAddresses } from "@/lib/email/utils";
import { useEmailCompose } from "@/hooks/use-email-compose";
import { useAiDraft } from "@/hooks/use-ai-draft";
import { MailComposerModal } from "./mail-composer-modal";
import { AiDraftControl } from "./ai-draft-control";

/** The addresses a reply, a reply-all or a forward starts with. */
function replyFields({
  mode,
  originalMessage,
}: Pick<ReplyForwardDialogProps, "mode" | "originalMessage">) {
  if (!originalMessage) return null;

  const { fromName, fromEmail, to: toRaw, subject: origSubject } = originalMessage;
  const senderName = fromName || fromEmail;
  const senderEmail = fromEmail;
  const toAddresses = parseAddresses(toRaw);
  const originalBody = originalMessage.bodyText || originalMessage.bodyPreview || "";
  const quotedLines = originalBody
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

  return {
    to:
      mode === "reply"
        ? `${senderName} <${senderEmail}>`
        : mode === "reply_all"
          ? [...new Set([`${senderName} <${senderEmail}>`, ...toAddresses])].join(", ")
          : "",
    subject:
      mode === "forward"
        ? origSubject.startsWith("Fwd: ")
          ? origSubject
          : `Fwd: ${origSubject}`
        : origSubject.startsWith("Re: ")
          ? origSubject
          : `Re: ${origSubject}`,
    body:
      mode === "forward"
        ? `---------- Forwarded message ---------\nFrom: ${senderName} <${senderEmail}>\nSubject: ${origSubject}\n\n${originalBody}`
        : `\n\n${quotedLines}`,
  };
}

interface ReplyForwardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "reply" | "reply_all" | "forward";
  originalMessage: {
    id: string;
    fromName: string | null;
    fromEmail: string;
    to: unknown;
    subject: string;
    bodyText: string | null;
    bodyPreview: string | null;
    accountId: string;
  } | null;
  onSuccess: () => void;
}

const MODES = {
  reply: { label: "Reply", icon: Reply },
  reply_all: { label: "Reply All", icon: ReplyAll },
  forward: { label: "Forward", icon: Forward },
} as const;

export function ReplyForwardDialog({
  open,
  onOpenChange,
  mode,
  originalMessage,
  onSuccess,
}: ReplyForwardDialogProps) {
  const {
    formProps,
    loadAccounts,
    reset,
    send,
    saveDraft,
    dirty,
    markSaved,
    setInReplyTo,
    setTo,
    setSubject,
    setBody,
    setError,
  } = useEmailCompose({ preferredAccountId: originalMessage?.accountId });
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const { generating, generate } = useAiDraft(
    useCallback((text: string) => setBody(text), [setBody]),
    useCallback((message: string) => setError(message), [setError]),
  );

  // Pre-fill fields when the dialog opens or the message changes
  useEffect(() => {
    if (!open || !originalMessage) return;

    // A reply belongs in the thread it answers; a forward starts one of its own.
    setInReplyTo(mode === "forward" ? null : originalMessage.id);
    const fields = replyFields({ mode, originalMessage });
    if (!fields) return;

    setTo(fields.to);
    setSubject(fields.subject);
    setBody(fields.body);
    // The prefill is what a reopened reply looks like, so closing it untouched
    // stores nothing.
    markSaved(fields);

    setTimeout(() => bodyRef.current?.focus(), 100);
  }, [open, originalMessage, mode, markSaved, setInReplyTo, setTo, setSubject, setBody]);

  useEffect(() => {
    if (open) void loadAccounts();
  }, [open, loadAccounts]);

  /** Closing keeps what was typed as a draft, the way the composer does. */
  const close = async () => {
    if (dirty && (await saveDraft())) onSuccess();
    reset();
    onOpenChange(false);
  };

  /** Discarding throws the reply away without storing it. */
  const discard = () => {
    reset();
    onOpenChange(false);
  };

  const handleSend = async () => {
    const outcome = await send();
    if (!outcome.ok) {
      if (outcome.error) toast.error(outcome.error);
      return;
    }
    discard();
    onSuccess();
  };

  const { label, icon } = MODES[mode];

  return (
    <MailComposerModal
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : void close())}
      title={label}
      icon={icon}
      {...formProps}
      onSend={handleSend}
      onSaveDraft={async () => {
        if (await saveDraft()) onSuccess();
      }}
      onDiscard={discard}
      bodyRef={bodyRef}
      bodyClassName="min-h-[160px] resize-y rounded-2xl border-0 bg-muted/50 text-sm shadow-none"
      footerLeading={
        <AiDraftControl
          label="Draft with AI"
          generating={generating}
          disabled={!originalMessage}
          onClick={() => {
            if (!originalMessage) return;
            void generate({ mode, messageId: originalMessage.id });
          }}
        />
      }
    />
  );
}
