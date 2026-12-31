"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  GitBranch,
  Loader2,
  Rocket,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToolCategoryList } from "@/components/shared/tool-category-list";
import { useFeatures } from "@/components/providers/features-provider";
import { fetchJson, postJson } from "@/lib/http";
import { SearchSelect } from "@/components/ui/search-select";
import type { GithubUserRepository } from "@/lib/github/user-repositories";
import { resolveProjectToolConfig } from "@/lib/pi/tool-config";
import { useCoderToolDefaults } from "@/hooks/use-coder-tool-defaults";
import type { ToolCategoryKey } from "@/lib/pi/tool-categories";
import { availableToolCategories } from "@/lib/permissions/tool-gating";
import type { ProjectKind } from "@/lib/coder/project-kind";
import { cn } from "@/lib/utils";

/** The name a clone URL suggests, so the field is not empty when it can be filled. */
function suggestedName(url: string): string {
  const last = url
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .split(/[/:]/)
    .filter(Boolean)
    .pop();
  return (last ?? "").replace(/\.git$/i, "");
}

interface CreatedProject {
  id: string;
  name: string;
}

/**
 * The questions the flow asks, in order.
 *
 * A documents project has no checkout to configure, so it skips the chat
 * questions and the setup script: the folder is the project.
 */
const STAGES = { details: "Project", chats: "Chats", tools: "Tools", start: "Start" } as const;
type Stage = keyof typeof STAGES;

function stagesFor(kind: ProjectKind): Stage[] {
  return kind === "docs" ? ["details", "tools", "start"] : ["details", "chats", "tools", "start"];
}

/** The two kinds, as the first question offers them. */
const KINDS: { value: ProjectKind; label: string; description: string }[] = [
  {
    value: "docs",
    label: "Documents",
    description: "A folder of notes, tables and reports your chats work on together.",
  },
  {
    value: "code",
    label: "Code",
    description: "A checkout with branches, pull requests and a terminal.",
  },
];

function UrlToggle({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id="project-use-url" checked={checked} onCheckedChange={onCheckedChange} />
      <Label htmlFor="project-use-url">Use a URL instead</Label>
    </div>
  );
}

/**
 * Set a project up: what it is, what the repo is, where its chats run, and what
 * the first chat should do.
 *
 * Every answer lands on the project row in one create, so a flow abandoned
 * halfway leaves nothing behind. An empty projects module opens this by itself,
 * which is the whole onboarding: no project, no chat, and the questions are
 * the only thing between the two.
 */
export function ProjectCreateDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `prompt` is the first message, when the user wrote one. */
  onCreated: (result: { project: CreatedProject; prompt: string | null }) => void;
}) {
  const [step, setStep] = useState(0);
  const [kind, setKind] = useState<ProjectKind>("code");
  const [name, setName] = useState("");
  const [cloneUrl, setCloneUrl] = useState("");
  /** The picked repository, when the source is the picker instead of a pasted URL. */
  const [pickedRepo, setPickedRepo] = useState<GithubUserRepository | null>(null);
  const [useUrl, setUseUrl] = useState(false);
  const [repositories, setRepositories] = useState<GithubUserRepository[]>([]);
  const [reposLoading, setReposLoading] = useState(true);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [ownWorktree, setOwnWorktree] = useState(true);
  const [branch, setBranch] = useState("");
  /** The remote's own branch, asked for once the clone URL is known. */
  const [detectedBranch, setDetectedBranch] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [script, setScript] = useState("");
  /** The categories the user changed; the rest follow the coder defaults. */
  const [tools, setTools] = useState<Partial<Record<ToolCategoryKey, boolean>>>({});
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stages = stagesFor(kind);
  const stage = stages[Math.min(step, stages.length - 1)] ?? "details";
  // A category whose feature this account lacks is not offered at all.
  const categories = availableToolCategories(useFeatures());
  const coderDefaults = useCoderToolDefaults(open);
  const toolConfig = resolveProjectToolConfig(tools, coderDefaults);

  const reset = () => {
    setStep(0);
    setKind("code");
    setName("");
    setCloneUrl("");
    setPickedRepo(null);
    setUseUrl(false);
    setRepositories([]);
    setReposLoading(true);
    setRepoError(null);
    setOwnWorktree(true);
    setBranch("");
    setDetectedBranch(null);
    setScript("");
    setTools({});
    setPrompt("");
    setError(null);
  };

  const projectName = name.trim() || suggestedName(cloneUrl);
  const canLeaveDetails = Boolean(projectName || cloneUrl.trim());
  const cloneSource = cloneUrl.trim();
  const code = kind === "code";

  // The picker is only a hint: no credential answers with an empty list and
  // the pasted URL stays. Read once per opening, like the tool defaults.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setReposLoading(true);
    fetchJson<{ repositories?: GithubUserRepository[] }>("/api/coder/projects/repositories")
      .then((body) => {
        if (!cancelled && Array.isArray(body.repositories)) setRepositories(body.repositories);
      })
      .catch((err: unknown) => {
        console.error("Failed to list GitHub repositories:", err);
        if (!cancelled)
          setRepoError(err instanceof Error ? err.message : "Failed to list repositories");
      })
      .finally(() => {
        if (!cancelled) setReposLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    setDetectedBranch(null);
    if (stage !== "chats" || !cloneSource) return;

    let cancelled = false;
    setProbing(true);
    postJson<{ branch: string | null }>("/api/coder/projects/default-branch", {
      cloneUrl: cloneSource,
    })
      .then((body) => {
        if (!cancelled) setDetectedBranch(body.branch);
      })
      .catch((err: unknown) => {
        console.error(`Failed to read the default branch of ${cloneSource}:`, err);
      })
      .finally(() => {
        if (!cancelled) setProbing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [stage, cloneSource]);

  const next = () => {
    if (stage === "details" && !canLeaveDetails) {
      setError("Give the project a name.");
      return;
    }
    setError(null);
    setStep((current) => Math.min(current + 1, stages.length - 1));
  };

  const submit = async () => {
    if (!projectName) {
      setStep(0);
      setError("Give the project a name.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const body = await postJson<{ project: CreatedProject & { defaultBranch: string } }>(
        "/api/coder/projects",
        {
          name: projectName,
          kind,
          ...(cloneUrl.trim() ? { cloneUrl: cloneUrl.trim() } : {}),
          // A documents project shares its folder, so the checkout questions
          // never reach the row.
          ...(code
            ? {
                chatMode: ownWorktree ? "worktree" : "repo",
                ...(branch.trim() ? { defaultBranch: branch.trim() } : {}),
                ...(script.trim() ? { setupScript: script } : {}),
              }
            : {}),
          ...(Object.keys(tools).length > 0 ? { toolConfig: tools } : {}),
        },
      );
      const first = prompt.trim();
      reset();
      onOpenChange(false);
      onCreated({ project: body.project, prompt: first || null });
    } catch (err) {
      console.error("Failed to create a project:", err);
      setError(err instanceof Error ? err.message : "Could not create the project.");
    } finally {
      setBusy(false);
    }
  };

  const last = stage === "start";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        onKeyDown={(event) => {
          // Enter moves the flow along, except where it belongs to a line break.
          if (event.key !== "Enter" || event.shiftKey || busy) return;
          if ((event.target as HTMLElement).tagName === "TEXTAREA") return;
          event.preventDefault();
          if (last) void submit();
          else next();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {stage === "details" ? "Set up a project" : projectName || "New project"}
          </DialogTitle>
          <DialogDescription>
            {stage === "details"
              ? "A project groups chats around one set of files. Pick what it holds; every chat works on those files."
              : stage === "chats"
                ? "Decide where the chats of this project work."
                : stage === "tools"
                  ? "Pick what a chat here starts with. Nothing has to change."
                  : code
                    ? "Prepare the checkout, and give the first chat something to do."
                    : "Give the first chat something to do."}
          </DialogDescription>
        </DialogHeader>

        {/* The step count, so the flow never feels longer than it is. */}
        <div className="flex items-center gap-2">
          {stages.map((label, index) => (
            <span key={label} className="flex flex-1 items-center gap-2">
              <span
                className={cn(
                  "console-label",
                  index === step ? "text-foreground" : "text-muted-foreground/60",
                )}
              >
                {index + 1}. {STAGES[label]}
              </span>
              {index < stages.length - 1 && <span className="bg-border h-px flex-1" />}
            </span>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4">
          {stage === "details" && (
            <>
              <div className="grid grid-cols-1 gap-2">
                <Label>Type</Label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {KINDS.map((option) => {
                    const selected = option.value === kind;
                    const Icon = option.value === "docs" ? FileText : GitBranch;
                    return (
                      <Button
                        key={option.value}
                        type="button"
                        variant={selected ? "secondary" : "outline"}
                        aria-pressed={selected}
                        onClick={() => setKind(option.value)}
                        className={cn(
                          "h-auto flex-col items-start gap-1.5 px-3 py-2.5 text-left whitespace-normal",
                          selected && "border-primary/60 ring-primary/20 ring-1",
                        )}
                      >
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <Icon className="h-4 w-4" />
                          {option.label}
                        </span>
                        <span className="text-muted-foreground text-xs leading-snug font-normal">
                          {option.description}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2">
                <Label htmlFor="project-name">Name</Label>
                <Input
                  id="project-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={code ? "saale-web" : "2026 quarterly reviews"}
                  autoComplete="off"
                />
              </div>

              {code && !useUrl && reposLoading ? (
                <div className="grid grid-cols-1 gap-2">
                  <Label>GitHub repository</Label>
                  <SkeletonRegion
                    label="Loading GitHub repositories"
                    className="grid grid-cols-1 gap-2"
                  >
                    <Skeleton className="h-8 w-full rounded-lg" />
                    <p className="text-muted-foreground text-xs">Loading repositories…</p>
                  </SkeletonRegion>
                  <UrlToggle checked={useUrl} onCheckedChange={setUseUrl} />
                </div>
              ) : code && !useUrl && repositories.length > 0 ? (
                <div className="grid grid-cols-1 gap-2">
                  <Label htmlFor="project-repo">GitHub repository</Label>
                  <SearchSelect
                    id="project-repo"
                    placeholder="Pick a repository"
                    searchPlaceholder="Search repositories"
                    emptyLabel="No repository matches that search."
                    value={pickedRepo?.cloneUrl ?? ""}
                    onChange={(next) => {
                      const repo = repositories.find((item) => item.cloneUrl === next) ?? null;
                      setPickedRepo(repo);
                      setCloneUrl(repo?.cloneUrl ?? "");
                    }}
                    options={[
                      {
                        value: "",
                        label: "No repository",
                        hint: "Start fresh",
                      },
                      ...repositories.map((repo) => ({
                        value: repo.cloneUrl,
                        label: repo.fullName,
                        hint: `${repo.isPrivate ? "Private" : "Public"}${repo.defaultBranch ? ` · ${repo.defaultBranch}` : ""}`,
                      })),
                    ]}
                  />
                  <p className="text-muted-foreground text-xs">
                    Optional. Leave it empty to start fresh.
                  </p>
                  <UrlToggle checked={useUrl} onCheckedChange={setUseUrl} />
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2">
                  <Label htmlFor="project-clone">Clone URL</Label>
                  <Input
                    id="project-clone"
                    value={cloneUrl}
                    onChange={(event) => {
                      setCloneUrl(event.target.value);
                      setPickedRepo(null);
                    }}
                    placeholder="https://github.com/owner/repo.git"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="text-muted-foreground text-xs break-all">
                    Optional. Leave this empty to start fresh. For a private repository, add your
                    GitHub token in Settings, under Integrations.
                    {repoError ? ` GitHub repositories could not be listed: ${repoError}` : ""}
                  </p>
                  {code && useUrl && <UrlToggle checked={useUrl} onCheckedChange={setUseUrl} />}
                </div>
              )}
            </>
          )}

          {stage === "tools" && (
            <ToolCategoryList
              categories={categories}
              config={toolConfig}
              onToggle={(key) => setTools((current) => ({ ...current, [key]: !toolConfig[key] }))}
            />
          )}

          {stage === "chats" && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <Label htmlFor="project-worktree">Own worktree per chat</Label>
                  <p className="text-muted-foreground mt-1 text-xs">
                    Every chat gets a branch and a directory of its own, so two chats never edit the
                    same files. Turn it off and the chats share the project&apos;s checkout.
                  </p>
                </div>
                <Switch
                  id="project-worktree"
                  className="mt-1"
                  checked={ownWorktree}
                  onCheckedChange={setOwnWorktree}
                />
              </div>

              <div className="grid grid-cols-1 gap-2">
                <Label htmlFor="project-branch">Default branch</Label>
                <Input
                  id="project-branch"
                  value={branch}
                  onChange={(event) => setBranch(event.target.value)}
                  placeholder={detectedBranch ?? "main"}
                  className="font-mono text-xs"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={200}
                />
                <p className="text-muted-foreground text-xs">
                  {probing
                    ? "Reading the remote's default branch…"
                    : detectedBranch
                      ? `What a new chat's branch starts from. The remote is on ${detectedBranch}.`
                      : cloneSource
                        ? "What a new chat's branch starts from. The remote did not say which branch it checks out, so main is the guess."
                        : "What a new chat's branch starts from. A new repo starts on main."}
                </p>
              </div>
            </>
          )}

          {stage === "start" && (
            <>
              {code && (
                <div className="grid grid-cols-1 gap-2">
                  <Label htmlFor="project-script">Setup script</Label>
                  <Textarea
                    id="project-script"
                    value={script}
                    onChange={(event) => setScript(event.target.value)}
                    placeholder="pnpm install"
                    rows={2}
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                  <p className="text-muted-foreground text-xs">
                    Runs once in the checkout before a chat&apos;s first command. You can add the
                    env files a checkout needs under the project settings.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2">
                <Label htmlFor="project-prompt">First prompt</Label>
                <Textarea
                  id="project-prompt"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={
                    code
                      ? "Read the repo and tell me what it does."
                      : "Read the folder and tell me what is in it."
                  }
                  rows={3}
                />
                <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <Sparkles className="h-3 w-3" />A chat starts with this as its first message.
                </p>
              </div>
            </>
          )}

          {error && <p className="text-destructive text-sm break-words">{error}</p>}
        </div>

        <DialogFooter>
          {step > 0 ? (
            <Button
              variant="ghost"
              onClick={() => setStep((current) => current - 1)}
              disabled={busy}
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
          )}

          {last ? (
            <Button onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
              {prompt.trim() ? "Create and start" : "Create project"}
            </Button>
          ) : (
            <Button onClick={next} disabled={busy}>
              Next
              <ArrowRight className="h-4 w-4" />
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
