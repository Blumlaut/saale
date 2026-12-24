"use client";

import { useEffect, useState } from "react";
import { GitPullRequestCreate, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { postJson } from "@/lib/http";
import type { CoderPullRequest } from "./use-coder-data";

export interface PullRequestInput {
  title: string;
  body: string;
  draft: boolean;
}

/**
 * The pull request to open, in a dialog.
 *
 * A title and description are written by hand or generated from the branch's
 * commits, then edited either way. The branch is pushed when the pull request
 * is created, so a dialog that closes early pushes nothing.
 */
export function CreatePullRequestDialog({
  open,
  onOpenChange,
  sessionId,
  branch,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  branch: string;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);

  const busy = generating || creating;
  const ready = title.trim() !== "" && !busy;

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setBody("");
    setDraft(false);
  }, [open]);

  const generate = async () => {
    setGenerating(true);
    try {
      const result = await postJson<{ draft: { title: string; body: string } }>(
        `/api/coder/sessions/${encodeURIComponent(sessionId)}/pull-request/generate`,
        {},
      );
      setTitle(result.draft.title);
      setBody(result.draft.body);
    } catch (err) {
      console.error(`Failed to generate a pull request draft for ${sessionId}:`, err);
      toast.error("Could not generate a draft", {
        description: err instanceof Error ? err.message.slice(0, 300) : undefined,
      });
    } finally {
      setGenerating(false);
    }
  };

  const create = async () => {
    if (!ready) return;
    setCreating(true);
    try {
      const result = await postJson<{ pullRequest: CoderPullRequest }>(
        `/api/coder/sessions/${encodeURIComponent(sessionId)}/pull-request`,
        { title: title.trim(), body: body.trim(), draft },
      );
      toast.success("Pull request opened", { description: result.pullRequest.url || undefined });
      onOpenChange(false);
    } catch (err) {
      console.error(`Failed to open a pull request for ${sessionId}:`, err);
      toast.error("Could not open a pull request", {
        description: err instanceof Error ? err.message.slice(0, 300) : undefined,
      });
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create pull request</DialogTitle>
          <DialogDescription>
            The branch {branch} is pushed, then opened from the title and description below.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2">
            <Switch id="pr-draft" checked={draft} disabled={busy} onCheckedChange={setDraft} />
            <Label htmlFor="pr-draft" className="text-xs">
              Create as draft
            </Label>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="pr-title">Title</Label>
            <Input
              id="pr-title"
              autoFocus
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="What this pull request does"
              disabled={busy}
              maxLength={256}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="pr-body">Description</Label>
            <Textarea
              id="pr-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={8}
              placeholder="Why this change, and what it changes"
              aria-label="Pull request description"
              className="min-h-32 resize-y text-sm"
              disabled={busy}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="secondary" onClick={() => void generate()} disabled={busy}>
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Generate with AI
          </Button>
          <Button disabled={!ready} onClick={() => void create()}>
            {creating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <GitPullRequestCreate className="h-3.5 w-3.5" />
            )}
            Create pull request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
