"use client";

import { useEffect, useState } from "react";
import { ExternalLink, GitPullRequestCreate, Loader2, Sparkles } from "lucide-react";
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
import { fetchJson, postJson } from "@/lib/http";
import type { CoderPullRequest } from "./use-coder-data";

/**
 * The pull request to open, in a dialog.
 *
 * A title and description are written by hand or generated from the branch's
 * commits, then edited either way. A branch carrying one commit opens with its
 * commit's subject already in the title. The branch is pushed when the pull
 * request is created, so a dialog that closes early pushes nothing.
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

    // A branch that carries one commit already knows its title.
    let cancelled = false;
    fetchJson<{ title: string | null }>(
      `/api/coder/sessions/${encodeURIComponent(sessionId)}/pull-request/suggestion`,
    )
      .then((result) => {
        const suggested = result?.title;
        if (cancelled || !suggested) return;
        // What the user typed or the draft model wrote wins.
        setTitle((current) => (current === "" ? suggested : current));
      })
      .catch((err) => {
        console.error(`Failed to read a pull request title suggestion for ${sessionId}:`, err);
      });

    return () => {
      cancelled = true;
    };
  }, [open, sessionId]);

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
    // Opened up front: creating a pull request takes long enough that the
    // browser stops honouring the click by the time the forge answers.
    const tab = window.open("about:blank", "_blank");
    try {
      const result = await postJson<{ pullRequest: CoderPullRequest }>(
        `/api/coder/sessions/${encodeURIComponent(sessionId)}/pull-request`,
        { title: title.trim(), body: body.trim(), draft },
      );
      const url = result.pullRequest.url;
      toast.success("Pull request opened", { description: url || undefined });
      if (!url) {
        tab?.close();
      } else if (tab && !tab.closed) {
        tab.opener = null;
        tab.location.replace(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      onOpenChange(false);
    } catch (err) {
      tab?.close();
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
              maxLength={20000}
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
            <span className="inline-flex items-center gap-1">
              Create pull request
              <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
