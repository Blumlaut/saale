"use client";

import { useCallback, useState } from "react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import type { McpServer, McpServerInput } from "@/hooks/use-mcp-servers";
import { McpServerDialog, type McpServerDialogCallbacks } from "./mcp-server-dialog";
import { McpServerRowActions } from "./mcp-server-row-actions";

/** The writes a manager drives, as `useMcpServers` offers them. */
export interface McpServerWrites {
  create: (input: McpServerInput) => Promise<unknown>;
  update: (id: string, input: McpServerInput) => Promise<unknown>;
  remove: (id: string) => Promise<void>;
}

/**
 * The open state and handlers around one server's dialog and delete
 * confirmation. Settings and a project's settings manage the same rows through
 * the same forms, so the wiring lives here once.
 */
export function useMcpServerManager(
  writes: McpServerWrites,
  options: { onDialogClose?: () => void } = {},
) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [signInOnOpen, setSignInOnOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<McpServer | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { onDialogClose } = options;

  const openAdd = useCallback(() => {
    setEditing(null);
    setSignInOnOpen(false);
    setDialogOpen(true);
  }, []);

  const openEdit = useCallback((server: McpServer) => {
    setEditing(server);
    setSignInOnOpen(false);
    setDialogOpen(true);
  }, []);

  /** The row's Sign in button: the dialog opens already starting the sign-in. */
  const openSignIn = useCallback((server: McpServer) => {
    setEditing(server);
    setSignInOnOpen(true);
    setDialogOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setDialogOpen(false);
    setSignInOnOpen(false);
    // A sign-in completed in the browser changes `hasOAuth`, which the open
    // dialog cannot see; the caller re-reads once it closes.
    onDialogClose?.();
  }, [onDialogClose]);

  const save = useCallback(
    async (input: McpServerInput) => {
      if (editing) return writes.update(editing.id, input);
      return writes.create(input);
    },
    [editing, writes],
  );

  const toggle = useCallback(
    async (server: McpServer, enabled: boolean) => {
      setBusyId(server.id);
      try {
        await writes.update(server.id, { enabled });
      } catch (err) {
        console.error("Failed to toggle the MCP server:", err);
      } finally {
        setBusyId(null);
      }
    },
    [writes],
  );

  const requestDelete = useCallback((server: McpServer) => setPendingDelete(server), []);

  const cancelDelete = useCallback(() => setPendingDelete(null), []);

  /** Runs the removal; a throw keeps the confirmation open with the message. */
  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    try {
      await writes.remove(pendingDelete.id);
    } catch (err) {
      console.error("Failed to remove the MCP server:", err);
      throw err;
    }
  }, [pendingDelete, writes]);

  return {
    openAdd,
    openEdit,
    openSignIn,
    closeDialog,
    save,
    toggle,
    requestDelete,
    cancelDelete,
    confirmDelete,
    busyId,
    dialogOpen,
    editing,
    signInOnOpen,
    pendingDelete,
  };
}

export type McpServerManager = ReturnType<typeof useMcpServerManager>;

/**
 * The row actions of one server a manager drives: its switch, its form, its
 * removal, and the sign-in for an endpoint without a stored one. A shared
 * server is the instance's, so it gets no actions.
 */
export function McpServerManagerRowActions({
  server,
  manager,
}: {
  server: McpServer;
  manager: McpServerManager;
}) {
  if (server.shared) return null;
  return (
    <McpServerRowActions
      server={server}
      busy={manager.busyId === server.id}
      onToggle={(enabled) => void manager.toggle(server, enabled)}
      onEdit={() => manager.openEdit(server)}
      onDelete={() => manager.requestDelete(server)}
      {...(server.transport === "http" && !server.hasOAuth
        ? { onSignIn: () => manager.openSignIn(server) }
        : {})}
    />
  );
}

/**
 * The dialog and the delete confirmation one manager drives; render them where
 * the manager is used. The row actions belong to the caller's list, which
 * reaches them through the manager's `openEdit`, `openSignIn`, `toggle` and
 * `requestDelete`.
 */
export function McpServerManagerDialogs({
  manager,
  /** Set for a project's servers: the dialog hides the scope switches. */
  projectId,
  deleteDescription,
  ...callbacks
}: McpServerDialogCallbacks & {
  manager: McpServerManager;
  projectId?: string | null;
  deleteDescription: string;
}) {
  const { dialogOpen, editing, signInOnOpen, pendingDelete } = manager;
  return (
    <>
      <McpServerDialog
        // Another server is another form, so nothing of the last one may show.
        key={editing?.id ?? "new"}
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) manager.closeDialog();
        }}
        server={editing}
        onSave={manager.save}
        allowStdio
        signInOnOpen={signInOnOpen}
        {...(callbacks.onTest ? { onTest: callbacks.onTest } : {})}
        {...(callbacks.onStartOAuth ? { onStartOAuth: callbacks.onStartOAuth } : {})}
        {...(callbacks.onOAuthStatus ? { onOAuthStatus: callbacks.onOAuthStatus } : {})}
        {...(callbacks.onSignOutOAuth ? { onSignOutOAuth: callbacks.onSignOutOAuth } : {})}
        {...(callbacks.onCompleteOAuth ? { onCompleteOAuth: callbacks.onCompleteOAuth } : {})}
        {...(callbacks.loadTools ? { loadTools: callbacks.loadTools } : {})}
        {...(callbacks.toolPolicies ? { toolPolicies: callbacks.toolPolicies } : {})}
        {...(callbacks.onToolPolicyChange
          ? { onToolPolicyChange: callbacks.onToolPolicyChange }
          : {})}
        {...(projectId ? { projectId } : {})}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Remove ${pendingDelete?.name ?? "this server"}?`}
        description={deleteDescription}
        confirmLabel="Remove"
        busyLabel="Removing…"
        onOpenChange={(open) => !open && manager.cancelDelete()}
        onConfirm={manager.confirmDelete}
      />
    </>
  );
}
