"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DialogActions } from "@/components/shared/dialog-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { postJson } from "@/lib/http";
import { broadcastFilesChanged } from "@/lib/files/events";

/** A file has to end in something; a document is the likeliest thing to want. */
const DEFAULT_NAME = "untitled.md";

/**
 * A new file in the folder that is open.
 *
 * The name is all it asks: the folder is where the user already is, and an
 * empty file that opens in front of them is easier to fill than a form is to
 * get right.
 */
export function NewDocumentDialog({
  open,
  onOpenChange,
  dir,
  target,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Workspace-relative folder the file lands in. */
  dir: string;
  /** File target token the folder lives behind: the user's or a shared project's. */
  target: string;
  onCreated: (path: string) => void;
}) {
  const [name, setName] = useState(DEFAULT_NAME);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/files/create?${new URLSearchParams({ target })}`, {
        path: dir,
        name: trimmed,
      });
      // Every view of this folder reads again, so the rail and the panel agree.
      broadcastFilesChanged();
      onOpenChange(false);
      setName(DEFAULT_NAME);
      onCreated(`${dir}/${trimmed}`);
    } catch (err) {
      console.error(`Failed to create ${trimmed} in ${dir}:`, err);
      setError(err instanceof Error ? err.message : "Could not create the file.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setName(DEFAULT_NAME);
          setError(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New document</DialogTitle>
          <DialogDescription>
            It is created empty in <span className="font-mono">{dir}</span> and opens in front of
            you.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-2">
          <Label htmlFor="new-document-name">Name</Label>
          <Input
            id="new-document-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
            }}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
          />
          {error && <p className="text-destructive text-xs break-words">{error}</p>}
        </div>

        <DialogActions
          onCancel={() => onOpenChange(false)}
          onConfirm={() => void create()}
          confirmLabel="Create"
          busy={busy}
          confirmDisabled={!name.trim()}
        />
      </DialogContent>
    </Dialog>
  );
}
