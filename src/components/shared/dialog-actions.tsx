"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

/**
 * Cancel and the one action a dialog exists for. The action carries a spinner
 * while it runs, and both buttons hold meanwhile.
 */
export function DialogActions({
  onCancel,
  onConfirm,
  confirmLabel,
  busy,
  confirmDisabled,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  busy: boolean;
  /** Held off while the form is not ready. */
  confirmDisabled?: boolean;
}) {
  return (
    <DialogFooter>
      <Button variant="ghost" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button onClick={onConfirm} disabled={busy || confirmDisabled}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {confirmLabel}
      </Button>
    </DialogFooter>
  );
}
