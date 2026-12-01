"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  MoreVertical,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Page, PageAction, PageActions, PageScroll } from "@/components/layout/page";
import { ForceDeleteDialog } from "@/components/shared/force-delete-dialog";
import { deleteJson } from "@/lib/http";
import { startChatSession } from "@/lib/chat-session";
import { formatRelativeDate } from "@/lib/format";
import { projectKindLabel } from "@/lib/coder/project-kind";
import { cn, ROW_ACTION } from "@/lib/utils";
import { ProjectCreateDialog } from "./project-create-dialog";
import { ProjectSettingsSheet } from "./project-settings-sheet";
import { useCoderChatStarter, useProjects, type CoderProjectSummary } from "./use-coder-data";

/** Where a project opens: its own page, whatever kind it is. */
function projectHref(projectId: string): string {
  return `/dashboard/coder/${projectId}`;
}

/**
 * The projects index: every project, whatever it holds.
 *
 * A row is a project, not a piece of work. What is inside one — documents, a
 * checkout, its chats — is that project's own page, because the two kinds show
 * different things and one page for both ends up showing neither.
 */
export function ProjectsIndex() {
  const router = useRouter();
  const { projects, loading, error, reload } = useProjects();
  const startChat = useCoderChatStarter();
  const [creating, setCreating] = useState(false);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CoderProjectSummary | null>(null);

  const created = async (result: { project: { id: string }; prompt: string | null }) => {
    if (!result.prompt) {
      router.push(projectHref(result.project.id));
      return;
    }
    try {
      const chat = await startChatSession({ projectId: result.project.id, message: result.prompt });
      router.push(`${projectHref(result.project.id)}/${chat.id}`);
    } catch (err) {
      console.error(`Failed to start the first chat of ${result.project.id}:`, err);
      router.push(projectHref(result.project.id));
    }
  };

  const remove = async (project: CoderProjectSummary, force: boolean) => {
    try {
      await deleteJson(
        `/api/coder/projects/${encodeURIComponent(project.id)}${force ? "?force=1" : ""}`,
      );
    } catch (err) {
      console.error(`Failed to delete project ${project.id}:`, err);
      throw err;
    }
    reload();
  };

  const chats = projects.reduce((total, project) => total + project.chatCount, 0);

  return (
    <Page className="gap-0">
      <GlassPanel className="flex h-full flex-col overflow-hidden border-0">
        <PageActions
          leading={
            <span className="console-label">
              {loading ? "loading" : `${projects.length} projects · ${chats} chats`}
            </span>
          }
        >
          <PageAction icon={Plus} label="New project" onClick={() => setCreating(true)} />
        </PageActions>

        <PageScroll>
          {error && <p className="text-destructive p-4 text-sm break-words">{error}</p>}

          {!error && !loading && projects.length === 0 && (
            <div className="flex flex-col items-center gap-3 p-6 text-center md:p-10">
              <FolderPlus className="text-muted-foreground h-8 w-8" />
              <p className="text-sm font-medium">No projects yet</p>
              <p className="text-muted-foreground max-w-md text-sm leading-relaxed">
                A project is a folder in your workspace. A documents project keeps notes and tables
                your chats work on together; a code project works in a checkout with branches and
                pull requests.
              </p>
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="h-4 w-4" />
                Create a project
              </Button>
            </div>
          )}

          {projects.map((project) => {
            const Icon = project.kind === "docs" ? FolderOpen : FolderGit2;
            return (
              <div
                key={project.id}
                data-slot="project-row"
                className="group border-border/40 hover:bg-accent/40 relative flex items-center gap-3 border-b px-4 py-2.5 transition-colors duration-150 last:border-b-0"
              >
                <Link
                  href={projectHref(project.id)}
                  className="absolute inset-0"
                  aria-label={project.name}
                />
                <Icon className="text-muted-foreground h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{project.name}</span>
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {projectKindLabel(project.kind)}
                    </Badge>
                  </div>
                  <div className="text-muted-foreground mt-0.5 truncate font-mono text-[11px]">
                    {project.repoPath}
                  </div>
                </div>
                <span className="text-muted-foreground hidden shrink-0 text-xs tabular-nums md:block">
                  {project.chatCount === 1 ? "1 chat" : `${project.chatCount} chats`}
                </span>
                <span className="text-muted-foreground hidden w-16 shrink-0 text-right text-xs tabular-nums md:block">
                  {project.lastActivityAt ? formatRelativeDate(project.lastActivityAt) : ""}
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={(triggerProps) => (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className={cn("relative shrink-0", ROW_ACTION)}
                        aria-label={`Actions for ${project.name}`}
                        {...triggerProps}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                    )}
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => void startChat(project.id)}>
                      <Plus className="mr-2 h-3.5 w-3.5" />
                      New chat
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => router.push(projectHref(project.id))}>
                      <FolderOpen className="mr-2 h-3.5 w-3.5" />
                      Open project
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setSettingsFor(project.id)}>
                      <Settings className="mr-2 h-3.5 w-3.5" />
                      Project settings
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => setDeleting(project)}>
                      <Trash2 className="mr-2 h-3.5 w-3.5" />
                      Delete project
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <ChevronRight className="text-muted-foreground/60 h-4 w-4 shrink-0" />
              </div>
            );
          })}
        </PageScroll>
      </GlassPanel>

      <ProjectSettingsSheet
        projectId={settingsFor}
        open={settingsFor !== null}
        onOpenChange={(open) => !open && setSettingsFor(null)}
        onSaved={reload}
      />

      <ProjectCreateDialog open={creating} onOpenChange={setCreating} onCreated={created} />

      <ForceDeleteDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="Its chats go with it. The folder goes when its tree is clean and every commit is pushed."
        discard="the uncommitted work in its folder and its chats' files"
        onDelete={(force) => (deleting ? remove(deleting, force) : Promise.resolve())}
      />
    </Page>
  );
}
