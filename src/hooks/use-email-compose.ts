"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";

import { fetchJson, postJson } from "@/lib/http";
import { splitEmailAddresses } from "@/lib/email/utils";
import type { EmailComposeForm } from "@/components/mail/email-compose-form";
import type { EmailAccount } from "@/types/shared";
import type { MailDraft } from "@/types/mail";

/** The draft fields and their handlers, ready to spread into `EmailComposeForm`. */
type DraftFormProps = Omit<
  Parameters<typeof EmailComposeForm>[0],
  "onSend" | "onDiscard" | "bodyRef" | "footerLeading" | "bodyClassName" | "headerContent"
>;

/** What a send did, or why it did nothing. */
export type SendOutcome = { ok: true } | { ok: false; error: string | null };

/** The empty draft, as the form starts with it. */
const EMPTY = { to: "", cc: "", bcc: "", subject: "", body: "" };

/**
 * The draft a compose or reply sheet sends: its fields, the account it sends
 * from, and the request.
 *
 * A draft can be kept on the mail server instead of sent (Thunderbird's "Save"
 * button), which is why the hook also owns the draft's id: saving again
 * replaces the copy in the account's Drafts folder rather than adding another.
 */
export function useEmailCompose(options?: { preferredAccountId?: string | null | undefined }) {
  const preferredAccountId = options?.preferredAccountId ?? null;

  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState("");

  /** The draft this form is editing, once the server has stored it. */
  const [draftId, setDraftId] = useState<string | null>(null);
  /** The fields as the last save or reopen left them, to tell an edit from a look. */
  const [saved, setSaved] = useState(EMPTY);
  /** The message this draft answers, by row id; the server resolves its headers. */
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const draftIdRef = useRef<string | null>(null);

  /** Treat fields as stored, so a form nobody touched closes without a save. */
  const markSaved = useCallback((fields: Partial<typeof EMPTY>) => {
    setSaved((current) => ({ ...current, ...fields }));
  }, []);

  const keepDraftId = useCallback((id: string | null) => {
    draftIdRef.current = id;
    setDraftId(id);
  }, []);

  const loadAccounts = useCallback(async () => {
    try {
      const data = await fetchJson<{ accounts: EmailAccount[] }>("/api/email/accounts");
      const loaded = data.accounts ?? [];
      setAccounts(loaded);
      setAccountId((current) => {
        if (current) return current;
        const preferred = preferredAccountId
          ? loaded.find((account) => account.id === preferredAccountId)
          : undefined;
        return preferred?.id ?? loaded[0]?.id ?? "";
      });
    } catch (err) {
      console.error("Failed to load email accounts:", err);
    }
  }, [preferredAccountId]);

  const reset = useCallback(() => {
    setSaved(EMPTY);
    setTo(EMPTY.to);
    setCc(EMPTY.cc);
    setBcc(EMPTY.bcc);
    setSubject(EMPTY.subject);
    setBody(EMPTY.body);
    setError("");
    setInReplyTo(null);
    keepDraftId(null);
  }, [keepDraftId]);

  /** Fill the form from a draft the server stored, so it can be finished and sent. */
  const applyDraft = useCallback(
    (draft: MailDraft) => {
      setAccountId(draft.accountId);
      setTo(draft.to.join(", "));
      setCc(draft.cc.join(", "));
      setBcc(draft.bcc.join(", "));
      setSubject(draft.subject);
      setBody(draft.body);
      setInReplyTo(draft.inReplyTo);
      setSaved({
        to: draft.to.join(", "),
        cc: draft.cc.join(", "),
        bcc: draft.bcc.join(", "),
        subject: draft.subject,
        body: draft.body,
      });
      keepDraftId(draft.id);
    },
    [keepDraftId],
  );

  const send = useCallback(async (): Promise<SendOutcome> => {
    if (!to.trim() || !accountId) return { ok: false, error: null };

    setSending(true);
    setError("");

    try {
      const result = await postJson<{ sentFolder: string | null }>(
        `/api/email/accounts/${accountId}/send`,
        {
          to: splitEmailAddresses(to),
          cc: splitEmailAddresses(cc),
          bcc: splitEmailAddresses(bcc),
          subject,
          body,
          ...(inReplyTo ? { inReplyTo } : {}),
        },
      );

      if (result.sentFolder) {
        toast.success("Email sent");
      } else {
        toast.warning("Email sent, but no copy could be filed in Sent");
      }

      // The draft has been sent, so its copy in Drafts is stale. A leftover draft
      // is far less bad than a failed send, so this does not change the outcome.
      const pendingDraft = draftIdRef.current;
      if (pendingDraft) {
        try {
          await fetchJson(`/api/email/drafts/${pendingDraft}`, { method: "DELETE" });
        } catch (err) {
          console.error("Failed to remove the sent draft from Drafts:", err);
        }
        keepDraftId(null);
      }

      return { ok: true };
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      return { ok: false, error: message };
    } finally {
      setSending(false);
    }
  }, [accountId, bcc, body, cc, inReplyTo, keepDraftId, subject, to]);

  /**
   * Keep the draft on the mail server so it shows up in Drafts on every client.
   * Returns whether anything was stored: an empty form has nothing to save.
   */
  const saveDraft = useCallback(async (): Promise<boolean> => {
    if (!accountId) return false;
    if (!to.trim() && !subject.trim() && !body.trim()) return false;

    setSavingDraft(true);
    setError("");

    try {
      const saved = await postJson<{ draft: { id: string; folder: string } }>("/api/email/drafts", {
        id: draftIdRef.current,
        accountId,
        to: splitEmailAddresses(to),
        cc: splitEmailAddresses(cc),
        bcc: splitEmailAddresses(bcc),
        subject,
        body,
        inReplyTo,
      });
      keepDraftId(saved.draft.id);
      setSaved({ to, cc, bcc, subject, body });
      toast.success("Draft saved");
      return true;
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      console.error("Failed to save the draft:", err);
      toast.error("Failed to save the draft");
      return false;
    } finally {
      setSavingDraft(false);
    }
  }, [accountId, bcc, body, cc, inReplyTo, keepDraftId, subject, to]);

  const formProps: DraftFormProps = {
    accounts,
    accountId,
    onAccountIdChange: setAccountId,
    to,
    onToChange: setTo,
    cc,
    onCcChange: setCc,
    bcc,
    onBccChange: setBcc,
    subject,
    onSubjectChange: setSubject,
    body,
    onBodyChange: setBody,
    error,
    sending,
    savingDraft,
    onSaveDraft: saveDraft,
  };

  /** Whether the form holds something the server does not. */
  const dirty =
    to !== saved.to ||
    cc !== saved.cc ||
    bcc !== saved.bcc ||
    subject !== saved.subject ||
    body !== saved.body;

  return {
    formProps,
    draftId,
    dirty,
    loadAccounts,
    reset,
    send,
    saveDraft,
    applyDraft,
    markSaved,
    setInReplyTo,
    // The sheets pre-fill a draft, so the setters come out too.
    setTo,
    setSubject,
    setBody,
    setError,
    sending,
  };
}
