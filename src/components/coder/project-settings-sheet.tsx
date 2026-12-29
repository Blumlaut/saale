"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToolCategoryList } from "@/components/shared/tool-category-list";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ModelPicker } from "@/components/shared/model-picker";
import { useFeatures } from "@/components/providers/features-provider";
import { useMcpServers } from "@/hooks/use-mcp-servers";
import { McpServerList } from "@/components/mcp/mcp-server-list";
import {
  McpServerManagerDialogs,
  McpServerManagerRowActions,
  useMcpServerManager,
} from "@/components/mcp/mcp-server-manager";
import { fetchJson, deleteJson, patchJson, postJson } from "@/lib/http";
import { githubRepoFromRemote } from "@/lib/coder/remote-url";
import { toPickerModelId, toStoredModelId } from "@/lib/pi/model-ref";
import { cn } from "@/lib/utils";
import { resolveProjectToolConfig } from "@/lib/pi/tool-config";
import { useCoderToolDefaults } from "@/hooks/use-coder-tool-defaults";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { useChatsChanged } from "@/hooks/use-chats-changed";
import { ParticipantAvatar } from "@/components/chat/participant-avatar";
import type { ProjectMemberSummary } from "@/lib/cowork/types";
import {
  DEFAULT_TRIAGE_TIMEOUT_MINUTES,
  MAX_TRIAGE_TIMEOUT_MINUTES,
  MIN_TRIAGE_TIMEOUT_MINUTES,
} from "@/lib/coder/issue-triage-rules";
import type { ToolCategoryKey } from "@/lib/pi/tool-categories";
import { availableToolCategories } from "@/lib/permissions/tool-gating";
import type { CoderChatMode } from "./use-coder-data";

/** One env file as the panel edits it. `key` survives a path being retyped. */
interface EnvFileDraft {
  key: number;
  path: string;
  content: string;
}

interface SettingsResponse {
  project: {
    id: string;
    name: string;
    slug: string;
    repoPath: string;
    defaultBranch: string;
    setupScript: string | null;
    envFiles: { path: string; content: string }[];
    chatMode: CoderChatMode;
    toolConfig: Partial<Record<ToolCategoryKey, boolean>>;
    originUrl: string | null;
    kind: string;
    triageEnabled: boolean;
    triageModel: string | null;
    triageTimeoutMinutes: number;
    triageLabels: string[];
  };
}

/**
 * A project's setup: what every chat's checkout starts with.
 *
 * A worktree is its own checkout, so an untracked `.env` in the repo never
 * reaches it and nothing is installed until someone asks. Both are set here,
 * once, instead of in every chat.
 */
export function ProjectSettingsSheet({
  projectId,
  open,
  onOpenChange,
  onSaved,
}: {
  projectId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the server accepted a save, so the list can re-read its row. */
  onSaved?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState("general");

  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [ownWorktree, setOwnWorktree] = useState(true);
  const [files, setFiles] = useState<EnvFileDraft[]>([]);
  const [script, setScript] = useState("");
  const [originUrl, setOriginUrl] = useState<string | null>(null);
  const [triageEnabled, setTriageEnabled] = useState(false);
  const [triageModel, setTriageModel] = useState<string | null>(null);
  const [triageTimeout, setTriageTimeout] = useState(String(DEFAULT_TRIAGE_TIMEOUT_MINUTES));
  const [triageLabels, setTriageLabels] = useState("");
  /** Only the categories the user changed; the rest follow the coder defaults. */
  const [tools, setTools] = useState<Partial<Record<ToolCategoryKey, boolean>>>({});
  const nextKey = useRef(0);
  // A category whose feature this account lacks is not offered at all.
  const categories = availableToolCategories(useFeatures());
  const coderDefaults = useCoderToolDefaults(open && projectId !== null);
  const toolConfig = resolveProjectToolConfig(tools, coderDefaults);

  useEffect(() => {
    setTab("general");
  }, [projectId, open]);

  useEffect(() => {
    if (!open || !projectId) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchJson<SettingsResponse>(`/api/coder/projects/${encodeURIComponent(projectId)}`)
      .then((data) => {
        if (cancelled) return;
        setName(data.project.name);
        setBranch(data.project.defaultBranch);
        setRepoPath(data.project.repoPath);
        setOwnWorktree(data.project.chatMode !== "repo");
        setScript(data.project.setupScript ?? "");
        setTools(data.project.toolConfig ?? {});
        setOriginUrl(data.project.originUrl);
        setTriageEnabled(data.project.triageEnabled ?? false);
        setTriageModel(data.project.triageModel ?? null);
        setTriageTimeout(
          String(data.project.triageTimeoutMinutes ?? DEFAULT_TRIAGE_TIMEOUT_MINUTES),
        );
        setTriageLabels((data.project.triageLabels ?? []).join(", "));
        setFiles(
          data.project.envFiles.map((file) => ({
            key: (nextKey.current += 1),
            path: file.path,
            content: file.content,
          })),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to load coder project ${projectId}:`, err);
        setError(err instanceof Error ? err.message : "Could not load the project");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const addFile = () => {
    setFiles((current) => [...current, { key: (nextKey.current += 1), path: "", content: "" }]);
  };

  const removeFile = (key: number) => {
    setFiles((current) => current.filter((file) => file.key !== key));
  };

  const editFile = (key: number, patch: Partial<EnvFileDraft>) => {
    setFiles((current) => current.map((file) => (file.key === key ? { ...file, ...patch } : file)));
  };

  const save = async () => {
    if (!projectId) return;
    setSaving(true);
    setError(null);
    try {
      await patchJson<SettingsResponse>(`/api/coder/projects/${encodeURIComponent(projectId)}`, {
        name: name.trim(),
        defaultBranch: branch.trim(),
        chatMode: ownWorktree ? ("worktree" as const) : ("repo" as const),
        envFiles: files.map(({ path: filePath, content }) => ({
          path: filePath.trim(),
          content,
        })),
        setupScript: script.trim() ? script : null,
        toolConfig: tools,
        triageEnabled,
        triageModel,
        triageTimeoutMinutes: Number(triageTimeout),
        triageLabels: triageLabels
          .split(",")
          .map((label) => label.trim())
          .filter(Boolean),
      });
      onSaved?.();
      // Open project chats read their effective tools from the server.
      broadcastChatsChanged();
      onOpenChange(false);
    } catch (err) {
      console.error(`Failed to save the settings of ${projectId}:`, err);
      setError(err instanceof Error ? err.message : "Could not save the settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col overflow-hidden p-0 sm:w-[520px] sm:max-w-none">
        <div className="flex h-full flex-col">
          <SheetHeader className="border-b px-4 pt-4 pb-3 md:px-6">
            <SheetTitle>Project settings</SheetTitle>
            {loading ? (
              <Skeleton className="h-2.5 w-48 rounded-md" />
            ) : (
              <SheetDescription className="truncate text-xs">{repoPath}</SheetDescription>
            )}
          </SheetHeader>

          <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
            <div className="overflow-x-auto border-b px-4 py-2 md:px-6">
              <TabsList>
                <TabsTrigger value="general">General</TabsTrigger>
                <TabsTrigger value="chats">Chats</TabsTrigger>
                <TabsTrigger value="tools">Tools</TabsTrigger>
                <TabsTrigger value="environment">Environment</TabsTrigger>
                <TabsTrigger value="setup">Setup</TabsTrigger>
                <TabsTrigger value="github">GitHub</TabsTrigger>
                <TabsTrigger value="members">Members</TabsTrigger>
              </TabsList>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
              {loading ? (
                <SkeletonRegion
                  label="Loading the project settings"
                  className="flex flex-col gap-4"
                >
                  {[0, 1].map((index) => (
                    <div key={index} className="flex flex-col gap-1.5">
                      <Skeleton className="h-3 w-20 rounded-md" />
                      <Skeleton className="h-8 w-full rounded-lg" />
                      <Skeleton className="h-2.5 w-2/3 rounded-md" />
                    </div>
                  ))}
                </SkeletonRegion>
              ) : (
                <>
                  <TabsContent value="general" className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="project-name">Name</Label>
                      <Input
                        id="project-name"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        maxLength={100}
                      />
                      <p className="text-muted-foreground text-xs">
                        The directory and the branches keep their slug, so renaming moves nothing on
                        disk.
                      </p>
                    </div>
                  </TabsContent>

                  <TabsContent value="chats" className="flex flex-col gap-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <Label htmlFor="project-worktree">Own worktree per chat</Label>
                        <p className="text-muted-foreground mt-1 text-xs">
                          Every chat gets a branch and a directory of its own. With it off, chats
                          run in the project&apos;s checkout on its branch. A chat that already has
                          a worktree keeps it.
                        </p>
                      </div>
                      <Switch
                        id="project-worktree"
                        className="mt-1"
                        checked={ownWorktree}
                        onCheckedChange={setOwnWorktree}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="project-branch">Default branch</Label>
                      <Input
                        id="project-branch"
                        value={branch}
                        onChange={(event) => setBranch(event.target.value)}
                        className="font-mono text-xs"
                        maxLength={200}
                      />
                      <p className="text-muted-foreground text-xs">
                        What a new chat&apos;s branch starts from. Chats that already have a
                        checkout keep theirs.
                      </p>
                    </div>
                  </TabsContent>

                  <TabsContent value="tools" className="flex flex-col gap-3">
                    <p className="text-muted-foreground text-xs">
                      The tool switches every chat in this project starts with. A chat&apos;s own
                      switches override these.
                    </p>
                    <ToolCategoryList
                      categories={categories}
                      config={toolConfig}
                      onToggle={(key) =>
                        setTools((current) => ({ ...current, [key]: !toolConfig[key] }))
                      }
                    />

                    {projectId ? (
                      <>
                        <Separator className="mx-2" />
                        <ProjectMcpServers projectId={projectId} />
                      </>
                    ) : null}
                  </TabsContent>

                  <TabsContent value="environment" className="flex flex-col gap-3">
                    <p className="text-muted-foreground text-xs">
                      Written into a chat&apos;s checkout before it starts, so every chat has the
                      same keys. A checkout that already holds a file keeps its version.
                    </p>

                    {files.length === 0 && (
                      <p className="text-muted-foreground text-xs">No files yet.</p>
                    )}

                    {files.map((file) => (
                      <div
                        key={file.key}
                        className="flex flex-col gap-1.5 rounded-lg border p-2"
                        data-testid="env-file"
                      >
                        <div className="flex items-center gap-1">
                          <Input
                            aria-label="Env file path"
                            value={file.path}
                            onChange={(event) => editFile(file.key, { path: event.target.value })}
                            placeholder=".env.local"
                            className="font-mono text-xs"
                          />
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove ${file.path || "env file"}`}
                            onClick={() => removeFile(file.key)}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                        <Textarea
                          aria-label={`Contents of ${file.path || "the env file"}`}
                          value={file.content}
                          onChange={(event) => editFile(file.key, { content: event.target.value })}
                          rows={5}
                          spellCheck={false}
                          className="font-mono text-xs"
                          placeholder="KEY=value"
                        />
                      </div>
                    ))}

                    <Button variant="outline" size="sm" className="self-start" onClick={addFile}>
                      <Plus /> Add file
                    </Button>
                  </TabsContent>

                  <TabsContent value="github" className="flex flex-col gap-4">
                    {githubRepoFromRemote(originUrl) ? (
                      <>
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <Label htmlFor="project-triage">Auto-triage new issues</Label>
                            <p className="text-muted-foreground mt-1 text-xs">
                              Saale reads new issues and proposes a fix. Issues that arrive while
                              the project is open are read on the next refresh.
                            </p>
                          </div>
                          <Switch
                            id="project-triage"
                            className="mt-1"
                            checked={triageEnabled}
                            onCheckedChange={setTriageEnabled}
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <Label>Triage model</Label>
                          <div className="flex min-w-0 items-center gap-2">
                            <ModelPicker
                              endpoint={
                                projectId
                                  ? `/api/providers/models?projectId=${encodeURIComponent(projectId)}`
                                  : "/api/providers/models"
                              }
                              value={triageModel ? toPickerModelId(triageModel) : ""}
                              onChange={(next) =>
                                setTriageModel(next ? toStoredModelId(next) : null)
                              }
                              placeholder="Default model"
                              className={cn(
                                "dark:bg-input/30 h-8 w-full justify-between rounded-lg border pr-2 pl-2.5 text-sm font-normal",
                                "sm:w-56",
                              )}
                            />
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className={cn("size-8 shrink-0", !triageModel && "invisible")}
                              aria-label="Use the default triage model"
                              tabIndex={triageModel ? 0 : -1}
                              onClick={() => setTriageModel(null)}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                          <p className="text-muted-foreground text-xs">
                            Reads the issues. Empty follows the issue triage model in Settings →
                            Models.
                          </p>
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="project-triage-labels">Only issues labelled</Label>
                          <Input
                            id="project-triage-labels"
                            value={triageLabels}
                            onChange={(event) => setTriageLabels(event.target.value)}
                            placeholder="bug, needs triage"
                            className="h-8 text-sm"
                          />
                          <p className="text-muted-foreground text-xs">
                            Reads an issue when it carries one of these labels. Empty reads every
                            open issue.
                          </p>
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="project-triage-timeout">Time limit</Label>
                          <div className="flex items-center gap-2">
                            <Input
                              id="project-triage-timeout"
                              type="number"
                              inputMode="numeric"
                              min={MIN_TRIAGE_TIMEOUT_MINUTES}
                              max={MAX_TRIAGE_TIMEOUT_MINUTES}
                              value={triageTimeout}
                              onChange={(event) => setTriageTimeout(event.target.value)}
                              className="h-8 w-24 text-sm"
                            />
                            <span className="text-muted-foreground text-xs">minutes</span>
                          </div>
                          <p className="text-muted-foreground text-xs">
                            Stops a triage that reads for longer than this. The reading ends as an
                            error.
                          </p>
                        </div>
                      </>
                    ) : (
                      <p className="text-muted-foreground text-xs">
                        This project&apos;s remote is not a GitHub repository, so there are no
                        issues or pull requests to read.
                      </p>
                    )}
                  </TabsContent>

                  <TabsContent value="setup" className="flex flex-col gap-2">
                    <Label htmlFor="project-setup">Run after a checkout is made</Label>
                    <Textarea
                      id="project-setup"
                      value={script}
                      onChange={(event) => setScript(event.target.value)}
                      rows={8}
                      spellCheck={false}
                      className="font-mono text-xs"
                      placeholder={"npm install\nnpm run db:generate"}
                    />
                    <p className="text-muted-foreground text-xs">
                      Runs in each new chat&apos;s checkout, with the env files already in place. A
                      failure is logged and the chat starts anyway.
                    </p>
                  </TabsContent>

                  <TabsContent value="members" className="flex flex-col gap-3">
                    {projectId ? <ProjectMembers projectId={projectId} /> : null}
                  </TabsContent>
                </>
              )}
            </div>

            {tab !== "members" && (
              <div className="flex flex-col gap-2 border-t px-4 py-3 md:px-6">
                {error && (
                  <p className="text-destructive text-xs break-words whitespace-pre-wrap">
                    {error}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={() => void save()} disabled={saving || loading}>
                    {saving && <Loader2 className="animate-spin" />}
                    Save
                  </Button>
                </div>
              </div>
            )}
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The project's MCP servers: the list, the forms and their dialogs.
 *
 * Its own component so the server list reads when the Tools tab shows, the way
 * the project row reads when the sheet opens, and nothing is fetched while the
 * sheet sits closed.
 */
function ProjectMcpServers({ projectId }: { projectId: string }) {
  const mcp = useMcpServers();
  const manager = useMcpServerManager(
    { create: mcp.createServer, update: mcp.updateServer, remove: mcp.deleteServer },
    { onDialogClose: () => void mcp.loadServers() },
  );
  const projectServers = mcp.servers.filter((server) => server.projectId === projectId);

  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Label className="text-sm">MCP servers</Label>
            <p className="text-muted-foreground text-xs">
              Connect in this project&apos;s chats only. Their approval is set under Tools in
              Settings.
            </p>
          </div>
          <Button size="sm" variant="outline" className="shrink-0" onClick={manager.openAdd}>
            <Plus className="h-3.5 w-3.5" /> Add server
          </Button>
        </div>

        {mcp.loading ? (
          <p className="text-muted-foreground text-xs">Loading servers…</p>
        ) : mcp.error ? (
          <p className="text-destructive text-xs">{mcp.error}</p>
        ) : projectServers.length === 0 ? (
          <p className="text-muted-foreground text-xs">No servers yet.</p>
        ) : (
          <div className="-mx-4 overflow-hidden rounded-lg border md:-mx-6">
            <McpServerList
              servers={projectServers}
              actions={(server) => <McpServerManagerRowActions server={server} manager={manager} />}
            />
          </div>
        )}
      </div>

      <McpServerManagerDialogs
        manager={manager}
        onTest={mcp.testServer}
        onStartOAuth={mcp.startOAuth}
        onOAuthStatus={mcp.readOAuthStatus}
        onSignOutOAuth={mcp.signOutOAuth}
        onCompleteOAuth={mcp.completeOAuth}
        projectId={projectId}
        deleteDescription="The project's chats lose this server's tools. Any OAuth sign-in or stored token for it is deleted."
      />
    </>
  );
}

interface MembersResponse {
  owner: ProjectMemberSummary;
  members: ProjectMemberSummary[];
  /** The tool categories this project's chats run with, as an invite warns. */
  toolCategories: { key: string; label: string }[];
}

/**
 * Who the project is shared with, and the invite form.
 *
 * Every member row carries a remove button.
 */
function ProjectMembers({ projectId }: { projectId: string }) {
  const [data, setData] = useState<MembersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectMemberSummary | null>(null);
  const [tick, setTick] = useState(0);
  const loaded = useRef(false);

  const refresh = useCallback(() => setTick((value) => value + 1), []);
  useChatsChanged(refresh);

  useEffect(() => {
    let cancelled = false;
    if (!loaded.current) setLoading(true);
    fetchJson<MembersResponse>(`/api/coder/projects/${encodeURIComponent(projectId)}/members`)
      .then((body) => {
        if (cancelled) return;
        loaded.current = true;
        setData(body);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to list the members of ${projectId}:`, err);
        setError(err instanceof Error ? err.message : "Could not load the members");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, tick]);

  const addMember = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = identifier.trim();
    if (!value || adding || !data) return;
    setAdding(true);
    setAddError(null);
    try {
      const result = await postJson<{ member: ProjectMemberSummary }>(
        `/api/coder/projects/${encodeURIComponent(projectId)}/members`,
        { identifier: value },
      );
      setIdentifier("");
      refresh();
      broadcastChatsChanged();
      toast.success(`Added ${result.member.name}`);
    } catch (err) {
      console.error(`Failed to add ${value} to project ${projectId}:`, err);
      setAddError(err instanceof Error ? err.message : "Could not add that account");
    } finally {
      setAdding(false);
    }
  };

  const removeMember = async () => {
    if (!removing) return;
    try {
      await deleteJson(
        `/api/coder/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(removing.id)}`,
      );
      refresh();
      broadcastChatsChanged();
      toast.success(`Removed ${removing.name}`);
    } catch (err) {
      console.error(`Failed to remove ${removing.id} from project ${projectId}:`, err);
      throw err;
    }
  };

  const tools = data?.toolCategories;
  const warning =
    tools === undefined
      ? null
      : tools.length > 0
        ? `Anyone you add can open this project's chats and use the tools enabled for it: ${tools.map((tool) => tool.label).join(", ")}.`
        : "Anyone you add can open this project's chats. No tool categories are enabled for it yet.";

  return (
    <>
      <form onSubmit={(event) => void addMember(event)} className="flex flex-col gap-1.5">
        <Label htmlFor="project-member-identifier">Add a member</Label>
        <div className="flex items-center gap-2">
          <Input
            id="project-member-identifier"
            value={identifier}
            onChange={(event) => setIdentifier(event.target.value)}
            placeholder="email or username"
            autoComplete="off"
            maxLength={200}
            disabled={!data}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={!data || adding || identifier.trim().length === 0}
          >
            {adding && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Add member
          </Button>
        </div>
        {addError && <p className="text-destructive text-xs break-words">{addError}</p>}
        {warning && <p className="text-muted-foreground text-xs">{warning}</p>}
      </form>

      {error && data && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-destructive text-xs break-words">{error}</p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}

      {loading ? (
        <SkeletonRegion label="Loading the project's members" className="flex flex-col gap-2">
          {[0, 1].map((index) => (
            <div key={index} className="flex items-center gap-2">
              <Skeleton className="size-6 rounded-full" />
              <Skeleton className="h-3 w-32 rounded-md" />
            </div>
          ))}
        </SkeletonRegion>
      ) : error && !data ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-destructive text-xs break-words">{error}</p>
          <Button variant="outline" size="sm" onClick={refresh}>
            Try again
          </Button>
        </div>
      ) : data ? (
        <div
          className="flex flex-col overflow-hidden rounded-lg border"
          data-slot="project-members"
        >
          {[data.owner, ...data.members].map((member, index, people) => (
            <div
              key={member.id}
              data-slot="project-member-row"
              className={cn(
                "flex items-center gap-2 px-2 py-2",
                index < people.length - 1 && "border-b",
              )}
            >
              <ParticipantAvatar participant={member} className="size-6 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{member.name}</span>
                  {index === 0 ? (
                    <span className="console-label text-muted-foreground">owner</span>
                  ) : null}
                </div>
                {member.username ? (
                  <span className="text-muted-foreground block truncate text-xs">
                    @{member.username}
                  </span>
                ) : null}
              </div>
              {index === 0 ? null : (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={`Remove ${member.name}`}
                  onClick={() => setRemoving(member)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing?.name ?? "this member"}?`}
        description="They lose access to the project's chats and files. You can add them again later."
        confirmLabel="Remove member"
        busyLabel="Removing…"
        onConfirm={removeMember}
      />
    </>
  );
}
