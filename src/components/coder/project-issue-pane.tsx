"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion, SkeletonText } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { MarkdownBubble } from "@/components/chat/markdown-bubble";
import { postJson } from "@/lib/http";
import { formatRelativeDate } from "@/lib/format";
import { startChatSession } from "@/lib/chat-session";
import { issueChatPrompt, issueChatTitle } from "@/lib/coder/issue-chat";
import type { ThreadRef } from "@/lib/coder/issue-path";
import { matchesTriageLabels } from "@/lib/coder/issue-triage-rules";
import type { IssueTriageResult, RepoThreadComment } from "@/lib/coder/issue-types";
import type { GithubRepoRef } from "@/lib/coder/remote-url";
import { formatModelId } from "@/lib/pi/model-ref";
import { cn } from "@/lib/utils";
import { useProjectThread } from "./use-project-issues";
import type { ProjectHeaderInfo } from "./use-project-header";
import { threadStateChip } from "./thread-state";

function severityTone(severity: string): string {
  switch (severity) {
    case "high":
      return "text-destructive";
    case "medium":
      return "text-amber-600 dark:text-amber-400";
    default:
      return "text-muted-foreground";
  }
}

function SectionTitle({ label, note }: { label: string; note?: string | null }) {
  return (
    <div className="flex items-center gap-2">
      <span className="console-label text-muted-foreground">{label}</span>
      {note ? <span className="text-muted-foreground truncate text-[10px]">{note}</span> : null}
    </div>
  );
}

/** The letter an author's avatar shows while its picture is absent. */
function authorInitial(author: string | null): string {
  return (author?.trim().charAt(0) || "?").toUpperCase();
}

/** One comment as a chat-style message, so its author is the first thing seen. */
function CommentPost({ comment }: { comment: RepoThreadComment }) {
  const author = comment.author ?? "someone";
  return (
    <article aria-label={`Comment by ${author}`} className="flex gap-3" data-slot="issue-comment">
      <Avatar className="bg-secondary hidden h-8 w-8 shrink-0 md:flex">
        {comment.avatarUrl ? <AvatarImage src={comment.avatarUrl} alt="" /> : null}
        <AvatarFallback className="bg-transparent text-xs font-medium">
          {authorInitial(comment.author)}
        </AvatarFallback>
      </Avatar>
      <div className="max-w-full min-w-0 space-y-1.5 md:max-w-[85%]">
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span className="text-foreground font-medium">{author}</span>
          <span>{formatRelativeDate(new Date(comment.createdAt))}</span>
        </div>
        <MarkdownBubble content={comment.body} hardBreaks allowHtml />
      </div>
    </article>
  );
}

function TriageResultView({ result }: { result: IssueTriageResult }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs break-words">{result.summary}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">{result.category}</Badge>
        <Badge variant="outline" className={severityTone(result.severity)}>
          {result.severity}
        </Badge>
        {result.files.map((file) => (
          <span key={file} className="text-muted-foreground font-mono text-[10px]">
            {file}
          </span>
        ))}
      </div>
      <p className="text-muted-foreground text-xs break-words whitespace-pre-wrap">
        {result.approach}
      </p>
    </div>
  );
}

/** The pane's body while the thread is still being read from the forge. */
function ThreadSkeleton() {
  return (
    <SkeletonRegion label="Reading the thread" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Skeleton className="h-4 w-3/4 rounded-md" />
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-3 w-16 rounded-md" />
          <Skeleton className="h-3 w-12 rounded-md" />
          <Skeleton className="h-3 w-24 rounded-md" />
        </div>
        <div className="flex gap-1">
          <Skeleton className="h-5 w-12 rounded-full" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      </div>
      <Skeleton className="h-20 w-full rounded-xl" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-2.5 w-20 rounded-md" />
        <Skeleton className="h-14 w-full max-w-[85%] rounded-2xl" />
      </div>
      <div className="flex flex-col gap-4">
        <Skeleton className="h-2.5 w-16 rounded-md" />
        {[0, 1].map((index) => (
          <div key={index} className="flex gap-3">
            <Skeleton className="hidden h-8 w-8 shrink-0 rounded-full md:block" />
            <div className="w-full max-w-[85%] space-y-1.5">
              <div className="flex gap-2">
                <Skeleton className="h-2.5 w-16 rounded-md" />
                <Skeleton className="h-2.5 w-10 rounded-md" />
              </div>
              <Skeleton className={cn("h-12 rounded-2xl", index === 0 ? "w-3/4" : "w-full")} />
            </div>
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

function TriageSkeleton() {
  return (
    <SkeletonRegion label="Saale is reading this issue" className="flex flex-col gap-2">
      <Skeleton className="h-3 w-4/5 rounded-md" />
      <div className="flex gap-1.5">
        <Skeleton className="h-5 w-14 rounded-full" />
        <Skeleton className="h-5 w-16 rounded-full" />
        <Skeleton className="h-5 w-24 rounded-full" />
      </div>
      <SkeletonText lines={2} lineClassName="h-2.5" />
    </SkeletonRegion>
  );
}

/**
 * One GitHub issue or pull request beside a code project's rail.
 *
 * The body and the comments are the thread itself; the triage card is what
 * Saale read into it, and the footer is where the user accepts a fix or hands
 * the thread to a chat.
 */
export function ProjectIssuePane({
  project,
  repo,
  thread,
}: {
  project: ProjectHeaderInfo;
  repo: GithubRepoRef;
  thread: ThreadRef;
}) {
  const router = useRouter();
  const { data, error, refreshing, reload, refresh } = useProjectThread(
    project.id,
    thread.kind,
    thread.number,
  );
  const [triaging, setTriaging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  const item = data?.thread ?? null;
  const viewError = error ?? data?.error ?? null;
  const triage = data?.triage ?? null;
  const settings = data?.triageSettings ?? null;
  const triageResult = triage?.status === "done" ? triage.result : null;
  const openUrl =
    item?.url ?? `${repo.url}/${thread.kind === "pr" ? "pull" : "issues"}/${thread.number}`;
  const state = item ? threadStateChip(item) : null;

  const startChat = async (approveFix: boolean) => {
    if (!item || starting) return;
    setStarting(true);
    setActionError(null);
    try {
      const chat = await startChatSession({
        projectId: project.id,
        title: issueChatTitle(item.kind, item.number, item.title),
        message: issueChatPrompt(item, { triage: triageResult, approveFix, instructions }),
      });
      router.push(`/dashboard/coder/${project.id}/${chat.id}`);
    } catch (err) {
      console.error(`Failed to start a chat for ${item.kind} #${item.number}:`, err);
      const message = err instanceof Error ? err.message : "Could not start the chat.";
      setActionError(message);
      toast.error(message);
    } finally {
      setStarting(false);
    }
  };

  const triageNow = async () => {
    if (triaging) return;
    setTriaging(true);
    setActionError(null);
    try {
      await postJson(
        `/api/coder/projects/${encodeURIComponent(project.id)}/issues/${thread.number}/triage`,
        { kind: thread.kind },
      );
      reload();
    } catch (err) {
      console.error(`Failed to start the triage of ${thread.kind} #${thread.number}:`, err);
      const message = err instanceof Error ? err.message : "Could not start the triage.";
      setActionError(message);
      toast.error(message);
    } finally {
      setTriaging(false);
    }
  };

  return (
    <GlassPanel className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className="border-border/30 flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <Button
          variant="ghost"
          size="icon-xs"
          className="md:hidden"
          aria-label="Back to the project"
          onClick={() => router.push(`/dashboard/coder/${project.id}`)}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium">
            {thread.kind === "pr" ? "Pull request" : "Issue"} #{thread.number}
          </p>
          <p className="text-muted-foreground truncate font-mono text-[10px]">
            {repo.owner}/{repo.name}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh this thread"
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          nativeButton={false}
          aria-label="Open on GitHub"
          render={<a href={openUrl} target="_blank" rel="noreferrer" />}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {viewError && <p className="text-destructive text-xs break-words">{viewError}</p>}
        {!viewError && !item && <ThreadSkeleton />}

        {item && state && (
          <>
            <div className="flex flex-col gap-1.5">
              <h2 className="text-sm font-medium break-words">{item.title}</h2>
              <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                <span className={cn("inline-flex items-center gap-1", state.tone)}>
                  {item.kind === "pr" ? (
                    <GitPullRequest className="h-3 w-3" />
                  ) : (
                    <CircleDot className="h-3 w-3" />
                  )}
                  {state.label}
                </span>
                {item.author ? <span>@{item.author}</span> : null}
                <span>updated {formatRelativeDate(new Date(item.updatedAt))}</span>
                {item.commentCount > 0 ? <span>{item.commentCount} comments</span> : null}
              </div>
              {item.labels.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {item.labels.map((label) => (
                    <Badge key={label} variant="secondary">
                      {label}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {item.kind === "issue" && (
              <section
                className="bg-muted border-border flex flex-col gap-2 rounded-xl border p-3"
                aria-label="Triage"
              >
                <SectionTitle
                  label="Triage"
                  note={triage?.model ? formatModelId(triage.model) : null}
                />
                {triage?.status === "pending" && <TriageSkeleton />}
                {triage?.status === "error" && (
                  <p className="text-destructive text-xs break-words">
                    {triage.error ?? "The triage failed."}
                  </p>
                )}
                {triageResult && <TriageResultView result={triageResult} />}
                {!triage && settings && !settings.triageEnabled && (
                  <p className="text-muted-foreground text-xs">
                    Auto-triage is off for this project. Turn it on in the project settings to have
                    Saale read new issues as they arrive.
                  </p>
                )}
                {!triage &&
                  item &&
                  settings?.triageEnabled &&
                  !matchesTriageLabels(item.labels, settings.triageLabels) && (
                    <p className="text-muted-foreground text-xs">
                      Auto-triage only reads issues labelled{" "}
                      {settings.triageLabels.map((label) => `"${label}"`).join(", ")}.
                    </p>
                  )}
                {!triage &&
                  item &&
                  settings?.triageEnabled &&
                  matchesTriageLabels(item.labels, settings.triageLabels) && (
                    <p className="text-muted-foreground text-xs">
                      Saale has not read this issue yet.
                    </p>
                  )}
              </section>
            )}

            <section className="flex flex-col gap-2" aria-label="Description">
              <SectionTitle label="Description" />
              {item.body.trim() ? (
                <MarkdownBubble
                  content={item.body}
                  hardBreaks
                  allowHtml
                  className="max-w-full md:max-w-[85%]"
                />
              ) : (
                <p className="text-muted-foreground text-xs">No description.</p>
              )}
            </section>

            {item.comments.length > 0 && (
              <section className="flex flex-col gap-4" aria-label="Comments">
                <SectionTitle label="Comments" note={String(item.comments.length)} />
                {item.comments.map((comment) => (
                  <CommentPost key={comment.id} comment={comment} />
                ))}
              </section>
            )}
          </>
        )}
      </div>

      {item && (
        <div className="border-border/30 flex shrink-0 flex-col gap-2 border-t px-3 py-2">
          <Textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="Instructions for the chat (optional)"
            aria-label="Instructions for the chat"
            rows={2}
            disabled={starting}
            className="max-h-32 min-h-10 resize-none"
          />
          {actionError && <p className="text-destructive text-xs break-words">{actionError}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {thread.kind === "issue" && triage?.status !== "pending" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triageNow()}
                disabled={triaging || starting}
              >
                {triaging ? <Loader2 className="animate-spin" /> : <Sparkles />}
                {triage ? "Triage again" : "Triage with Saale"}
              </Button>
            )}
            {triageResult ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void startChat(false)}
                  disabled={starting}
                >
                  Start chat
                </Button>
                <Button size="sm" onClick={() => void startChat(true)} disabled={starting}>
                  {starting && <Loader2 className="animate-spin" />}
                  Approve fix
                </Button>
              </>
            ) : (
              <Button size="sm" onClick={() => void startChat(false)} disabled={starting}>
                {starting && <Loader2 className="animate-spin" />}
                Start chat
              </Button>
            )}
          </div>
        </div>
      )}
    </GlassPanel>
  );
}
