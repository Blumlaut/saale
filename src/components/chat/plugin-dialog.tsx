"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle, Check, Puzzle } from "lucide-react";
import { parseSelectChoices, type SelectChoices } from "@/lib/plugin-ui/select-choices";
import { cn } from "@/lib/utils";
import type { PluginDialogData } from "./types";

/**
 * A dialog a plugin opened through Pi's `ctx.ui`.
 *
 * The run is blocked until it is answered. The buttons answer it and the
 * plugin gets Pi's own values back, `undefined`/`false`, exactly as a terminal
 * dialog would give it. "Not now" hides the dialog behind the alert row.
 */
export function PluginDialog({
  sessionId,
  dialog,
  onSettled,
  onHide,
}: {
  sessionId: string;
  dialog: PluginDialogData;
  /** Called once the answer (or the cancellation) reached the server. */
  onSettled: (id: string) => void;
  /** Dismissed without deciding: the dialog stays pending behind the alert row. */
  onHide: () => void;
}) {
  const [text, setText] = useState(dialog.prefill ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A dialog's own state belongs to its id: the next one starts fresh.
  useEffect(() => {
    setText(dialog.prefill ?? "");
    setBusy(false);
    setError(null);
  }, [dialog.id, dialog.prefill]);

  const answer = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}/plugin-ui`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: dialog.id, ...body }),
      });
      // 404 is an answer that landed first somewhere else. Anything else that
      // failed never reached the plugin, which is still blocked on it.
      if (response.ok || response.status === 404) {
        onSettled(dialog.id);
        return;
      }
      console.error("Plugin dialog answer failed:", await response.text());
      setError("That answer did not reach the plugin. Try again.");
    } catch (err) {
      console.error("Plugin dialog answer failed:", err);
      setError("That answer did not reach the plugin. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => void answer({ cancelled: true });

  const select: SelectChoices | null =
    dialog.kind === "select" ? parseSelectChoices(dialog.options ?? []) : null;
  const submit = select?.submit ?? null;

  return (
    // Controlled open: Escape and the backdrop leave the dialog alone. The
    // run is blocked either way, so hiding it is a button, not an accident.
    <Dialog open>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        // The plugin's answer is the only way out besides cancelling.
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="flex items-start gap-2 pr-6 text-base">
            <Puzzle className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{dialog.title}</span>
          </DialogTitle>
          <DialogDescription className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>A plugin is waiting for your answer before it can continue.</span>
          </DialogDescription>
        </DialogHeader>

        {dialog.message && (
          <p className="text-sm break-words whitespace-pre-wrap">{dialog.message}</p>
        )}

        {error && (
          <p className="text-destructive flex items-start gap-1.5 text-xs">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        )}

        {select && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              {select.choices.map((choice) => (
                <Button
                  key={choice.value}
                  variant="secondary"
                  className="h-auto min-h-9 justify-start gap-2.5 px-3 py-2 text-left"
                  disabled={busy}
                  {...(select.kind ? { "aria-pressed": choice.selected } : {})}
                  onClick={() => void answer({ value: choice.value })}
                >
                  {select.kind && (
                    <span
                      aria-hidden
                      className={cn(
                        "border-border flex h-4 w-4 shrink-0 items-center justify-center border",
                        select.kind === "multiple" ? "rounded-sm" : "rounded-full",
                        choice.selected && "border-primary text-primary",
                      )}
                    >
                      {choice.selected && <Check className="h-3 w-3" />}
                    </span>
                  )}
                  <span className="min-w-0 break-words">{choice.label}</span>
                </Button>
              ))}
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" size="sm" disabled={busy} onClick={onHide}>
                Not now
              </Button>
              {submit && (
                <Button disabled={busy} onClick={() => void answer({ value: submit.value })}>
                  {submit.label}
                </Button>
              )}
            </div>
          </div>
        )}

        {dialog.kind === "confirm" && (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="ghost" disabled={busy} onClick={onHide}>
              Not now
            </Button>
            <Button variant="secondary" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void answer({ confirmed: true })}>
              Confirm
            </Button>
          </div>
        )}

        {(dialog.kind === "input" || dialog.kind === "editor") && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void answer({ value: text });
            }}
          >
            {dialog.kind === "input" ? (
              <Input
                autoFocus
                value={text}
                placeholder={dialog.placeholder ?? ""}
                onChange={(event) => setText(event.target.value)}
              />
            ) : (
              <Textarea
                autoFocus
                rows={6}
                value={text}
                placeholder={dialog.placeholder ?? ""}
                className="text-sm"
                onChange={(event) => setText(event.target.value)}
              />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="ghost" disabled={busy} onClick={onHide}>
                Not now
              </Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                Send
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
