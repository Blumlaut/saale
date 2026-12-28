"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GripVertical,
  LogOut,
  MoreVertical,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Spinner } from "@/components/ui/spinner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Page, PageAction, PageActions, PageScroll } from "@/components/layout/page";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ForceDeleteDialog } from "@/components/shared/force-delete-dialog";
import { useCurrentUser } from "@/hooks/use-current-user";
import { cn } from "@/lib/utils";
import { deleteJson, patchJson } from "@/lib/http";
import { startChatSession } from "@/lib/chat-session";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { formatRelativeDate } from "@/lib/format";
import { PROJECT_KINDS, projectKindLabel } from "@/lib/coder/project-kind";
import { ProjectCreateDialog } from "./project-create-dialog";
import { ProjectSettingsSheet } from "./project-settings-sheet";
import { useCoderChatStarter, useProjects, type CoderProjectSummary } from "./use-coder-data";

/** Where a project opens: its own page, whatever kind it is. */
function projectHref(projectId: string): string {
  return `/dashboard/coder/${projectId}`;
}

/**
 * One project row. A project the viewer owns takes the drag and the move
 * buttons. A shared one carries the owner's name under its path.
 */
function ProjectRow({
  project,
  subtitle,
  draggable = false,
  dragging = false,
  onDragStart,
  onDragOver,
  onDragEnd,
  move,
  menu,
  className,
}: {
  project: CoderProjectSummary;
  /** A second line under the repo path, on a project shared with the viewer. */
  subtitle?: string | null;
  draggable?: boolean;
  dragging?: boolean;
  onDragStart?: (event: React.DragEvent) => void;
  onDragOver?: (event: React.DragEvent) => void;
  onDragEnd?: () => void;
  /** The move up and down buttons, on a list the viewer orders. */
  move?: React.ReactNode;
  menu: React.ReactNode;
  className?: string;
}) {
  const Icon = project.kind === "docs" ? FolderOpen : FolderGit2;

  return (
    <div
      data-slot="project-row"
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      className={cn(
        "group border-border/40 hover:bg-accent/40 relative flex items-center gap-3 border-b px-4 py-2.5 transition-colors duration-150",
        dragging && "bg-accent/40 opacity-60",
        className,
      )}
    >
      <Link
        href={projectHref(project.id)}
        // The row owns the drag; the anchor only opens the row.
        draggable={false}
        className={cn(
          "absolute inset-0",
          draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
        )}
        aria-label={project.name}
      />
      {draggable && (
        <GripVertical className="text-muted-foreground/50 hidden h-4 w-4 shrink-0 cursor-grab md:block" />
      )}
      <Icon className="text-muted-foreground h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {project.isGenerating ? (
            <Spinner className="text-muted-foreground h-3 w-3 shrink-0" label="Generating" />
          ) : project.unreadChatCount > 0 ? (
            <span
              role="img"
              aria-label="Unread chats"
              title="Unread chats"
              className="bg-primary inline-block size-1.5 shrink-0 rounded-full"
            />
          ) : null}
          <span className="truncate text-sm font-medium">{project.name}</span>
        </div>
        <div className="text-muted-foreground mt-0.5 truncate font-mono text-[11px]">
          {project.repoPath}
        </div>
        {subtitle ? (
          <div className="text-muted-foreground mt-0.5 truncate text-[11px]">{subtitle}</div>
        ) : null}
      </div>
      <span className="text-muted-foreground hidden shrink-0 text-xs tabular-nums md:block">
        {project.chatCount === 1 ? "1 chat" : `${project.chatCount} chats`}
      </span>
      <span className="text-muted-foreground hidden w-16 shrink-0 text-right text-xs tabular-nums md:block">
        {project.lastActivityAt ? formatRelativeDate(project.lastActivityAt) : ""}
      </span>
      {move}
      {menu}
      <ChevronRight className="text-muted-foreground/60 h-4 w-4 shrink-0" />
    </div>
  );
}

/** A project row's actions menu: the items every project offers, then the row's own. */
function ProjectRowMenu({
  project,
  onStartChat,
  children,
}: {
  project: CoderProjectSummary;
  onStartChat: (projectId: string) => void;
  children: React.ReactNode;
}) {
  const router = useRouter();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(triggerProps) => (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="relative shrink-0"
            aria-label={`Actions for ${project.name}`}
            {...triggerProps}
          >
            <MoreVertical className="h-4 w-4" />
          </Button>
        )}
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onStartChat(project.id)}>
          <Plus className="mr-2 h-3.5 w-3.5" />
          New chat
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => router.push(projectHref(project.id))}>
          <FolderOpen className="mr-2 h-3.5 w-3.5" />
          Open project
        </DropdownMenuItem>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The projects index: every project, grouped by kind, drag to reorder within
 * a kind.
 *
 * A row is a project, not a piece of work. What is inside one — documents, a
 * checkout, its chats — is that project's own page, because the two kinds show
 * different things and one page for both ends up showing neither.
 */
export function ProjectsIndex() {
  const router = useRouter();
  const { projects, sharedProjects, loading, error, reload } = useProjects();
  const currentUser = useCurrentUser();
  const startChat = useCoderChatStarter();
  const [creating, setCreating] = useState(false);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CoderProjectSummary | null>(null);
  const [leaving, setLeaving] = useState<CoderProjectSummary | null>(null);

  // The drag's preview: a flat id order, from which the sections are cut. The
  // server stays the source of truth; this is what the rows paint while the
  // drag is in flight.
  const [draft, setDraft] = useState<string[]>(() => projects.map((project) => project.id));
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);

  const loadedIds = useMemo(() => projects.map((project) => project.id), [projects]);
  const byId = useMemo(
    () => new Map(projects.map((project) => [project.id, project] as const)),
    [projects],
  );
  // The re-sync key is the order of the ids, not the projects themselves, so a
  // harmless refetch (same rows, same order) does not drop a drag in flight.
  const loadedIdsKey = loadedIds.join("|");

  // The server answers (a refetch after a chat lands, a reload after a save
  // failed), and the rows follow it.
  useEffect(() => {
    setDraft(loadedIds);
  }, [loadedIdsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const ordered = useMemo(
    () =>
      draft
        .map((id) => byId.get(id))
        .filter((project): project is CoderProjectSummary => project !== undefined),
    [draft, byId],
  );

  const sections = useMemo(
    () =>
      PROJECT_KINDS.map((kind) => ({
        kind,
        projects: ordered.filter((project) => project.kind === kind),
      })).filter((section) => section.projects.length > 0),
    [ordered],
  );

  const commit = useCallback(
    (next: string[]) => {
      setReorderError(null);
      const changed = next.length === loadedIds.length && next.some((id, i) => id !== loadedIds[i]);
      if (!changed) {
        setDraft(loadedIds);
        return;
      }
      setSaving(true);
      patchJson("/api/coder/projects", { orderedIds: next })
        .catch((err: unknown) => {
          console.error("Failed to reorder projects:", err);
          setReorderError(err instanceof Error ? err.message : "Could not reorder projects");
          setDraft(loadedIds);
          reload();
        })
        .finally(() => setSaving(false));
    },
    [loadedIds, reload],
  );

  const finishDrag = useCallback(() => {
    setDraggingId(null);
    commit(draft);
  }, [draft, commit]);

  // The buttons' counterpart to the drag: one step within the same kind.
  const moveProject = useCallback(
    (projectId: string, offset: number) => {
      const section = sections.find((s) => s.projects.some((project) => project.id === projectId));
      if (!section) return;
      const index = section.projects.findIndex((project) => project.id === projectId);
      const target = section.projects[index + offset];
      if (!target) return;
      const from = draft.indexOf(projectId);
      const to = draft.indexOf(target.id);
      if (from === -1 || to === -1 || from === to) return;
      const next = [...draft];
      next.splice(from, 1);
      next.splice(to, 0, projectId);
      setDraft(next);
      commit(next);
    },
    [sections, draft, commit],
  );

  const handleDragStart = useCallback((event: React.DragEvent, id: string) => {
    event.dataTransfer.setData("text/plain", id);
    event.dataTransfer.effectAllowed = "move";
    setReorderError(null);
    setDraggingId(id);
  }, []);

  const handleDragOver = useCallback(
    (event: React.DragEvent, targetId: string) => {
      event.preventDefault();
      if (!draggingId || draggingId === targetId) return;
      const dragging = byId.get(draggingId);
      const target = byId.get(targetId);
      // Only within the same kind: a row's kind is the section it belongs to.
      if (!dragging || !target || dragging.kind !== target.kind) return;
      setDraft((previous) => {
        const from = previous.indexOf(draggingId);
        const to = previous.indexOf(targetId);
        if (from === -1 || to === -1 || from === to) return previous;
        const next = [...previous];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved as string);
        return next;
      });
    },
    [draggingId, byId],
  );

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

  const leave = async (project: CoderProjectSummary) => {
    if (!currentUser) throw new Error("Still loading your account. Try again.");
    try {
      await deleteJson(
        `/api/coder/projects/${encodeURIComponent(project.id)}/members/${encodeURIComponent(currentUser.id)}`,
      );
    } catch (err) {
      console.error(`Failed to leave project ${project.id}:`, err);
      throw err;
    }
    reload();
    broadcastChatsChanged();
  };

  const listed = [...projects, ...sharedProjects];
  const chats = listed.reduce((total, project) => total + project.chatCount, 0);

  return (
    <Page className="gap-0">
      <GlassPanel className="flex h-full flex-col overflow-hidden border-0">
        <PageActions
          leading={
            <span className="console-label">
              {loading ? "loading" : `${listed.length} projects · ${chats} chats`}
            </span>
          }
        >
          <PageAction icon={Plus} label="New project" onClick={() => setCreating(true)} />
        </PageActions>

        <PageScroll>
          {error && <p className="text-destructive p-4 text-sm break-words">{error}</p>}
          {reorderError && (
            <p className="text-destructive border-border/40 border-b p-4 text-sm break-words">
              {reorderError}
            </p>
          )}

          {!error && !loading && listed.length === 0 && (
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

          {sections.map((section) => (
            <section key={section.kind}>
              <h2 className="console-label border-border/40 bg-card sticky top-0 z-10 flex items-center gap-2 border-b px-4 py-1.5">
                {projectKindLabel(section.kind)}
                <span aria-hidden="true" className="text-muted-foreground/50">
                  {section.projects.length}
                </span>
              </h2>
              {section.projects.map((project, index) => {
                const isLastInSection = index === section.projects.length - 1;
                return (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    draggable={!saving}
                    dragging={draggingId === project.id}
                    onDragStart={(event) => handleDragStart(event, project.id)}
                    onDragOver={(event) => handleDragOver(event, project.id)}
                    onDragEnd={finishDrag}
                    className={cn(isLastInSection && "border-b-0")}
                    move={
                      <span className="flex shrink-0 gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="relative size-8"
                          aria-label={`Move ${project.name} up`}
                          disabled={saving || index === 0}
                          onClick={() => moveProject(project.id, -1)}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="relative size-8"
                          aria-label={`Move ${project.name} down`}
                          disabled={saving || index === section.projects.length - 1}
                          onClick={() => moveProject(project.id, 1)}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                      </span>
                    }
                    menu={
                      <ProjectRowMenu project={project} onStartChat={startChat}>
                        <DropdownMenuItem onClick={() => setSettingsFor(project.id)}>
                          <Settings className="mr-2 h-3.5 w-3.5" />
                          Project settings
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setDeleting(project)}
                        >
                          <Trash2 className="mr-2 h-3.5 w-3.5" />
                          Delete project
                        </DropdownMenuItem>
                      </ProjectRowMenu>
                    }
                  />
                );
              })}
            </section>
          ))}

          {sharedProjects.length > 0 && (
            <section>
              <h2 className="console-label border-border/40 bg-card sticky top-0 z-10 flex items-center gap-2 border-b px-4 py-1.5">
                Shared
                <span aria-hidden="true" className="text-muted-foreground/50">
                  {sharedProjects.length}
                </span>
              </h2>
              {sharedProjects.map((project, index) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  subtitle={project.ownerName ? `shared by ${project.ownerName}` : null}
                  className={cn(index === sharedProjects.length - 1 && "border-b-0")}
                  menu={
                    <ProjectRowMenu project={project} onStartChat={startChat}>
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={!currentUser}
                        onClick={() => setLeaving(project)}
                      >
                        <LogOut className="mr-2 h-3.5 w-3.5" />
                        Leave project
                      </DropdownMenuItem>
                    </ProjectRowMenu>
                  }
                />
              ))}
            </section>
          )}
        </PageScroll>
      </GlassPanel>

      <ProjectSettingsSheet
        projectId={settingsFor}
        open={settingsFor !== null}
        onOpenChange={(open) => !open && setSettingsFor(null)}
        onSaved={reload}
      />

      <ProjectCreateDialog open={creating} onOpenChange={setCreating} onCreated={created} />

      <ConfirmDialog
        open={leaving !== null}
        onOpenChange={(open) => !open && setLeaving(null)}
        title={`Leave ${leaving?.name ?? "this project"}?`}
        description="You lose access to its chats and files. The project stays with its owner."
        confirmLabel="Leave project"
        busyLabel="Leaving…"
        onConfirm={() => (leaving ? leave(leaving) : Promise.resolve())}
      />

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
