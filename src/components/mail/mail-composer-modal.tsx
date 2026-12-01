"use client";

import type { LucideIcon } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { EmailComposeForm, type EmailComposeFormProps } from "./email-compose-form";

interface MailComposerModalProps extends EmailComposeFormProps {
  open: boolean;
  /** Closing keeps what was typed as a draft, so this is a request, not an event. */
  onOpenChange: (open: boolean) => void;
  title: string;
  icon: LucideIcon;
}

/**
 * The window a mail is written in: a dialog over the mailbox, tall enough for a
 * letter and never taller than the screen, with the send actions pinned.
 */
export function MailComposerModal({
  open,
  onOpenChange,
  title,
  icon: Icon,
  ...form
}: MailComposerModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92dvh,52rem)] w-full max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <EmailComposeForm
          {...form}
          bodyClassName={
            form.bodyClassName ??
            "min-h-[160px] resize-y rounded-2xl border-0 bg-muted/50 shadow-none"
          }
          headerContent={
            <>
              <Icon className="h-4 w-4" />
              {title}
            </>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
