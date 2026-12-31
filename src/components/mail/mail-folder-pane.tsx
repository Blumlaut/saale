"use client";

import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  AtSign,
  ChevronRight,
  FileText,
  Inbox,
  Loader2,
  Mail,
  MailPlus,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HeightReveal } from "@/components/shared/height-reveal";
import { GlassPanel } from "@/components/ui/glass-panel";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { roleLabel, sameSelection } from "@/lib/email/mailbox-tree";
import { getTagColor } from "@/lib/email/tags";
import { cn } from "@/lib/utils";
import type {
  MailAccountMailboxes,
  MailFolderNode,
  MailRole,
  MailboxesResponse,
  MailboxSelection,
} from "@/types/mail";

export interface MailFolderPaneProps {
  mailboxes: MailboxesResponse;
  selection: MailboxSelection;
  onSelect: (selection: MailboxSelection) => void;
  tagFilter: string | null;
  onTagFilterChange: (tag: string | null) => void;
  /** True while the first load is still running and no accounts are known yet. */
  loading: boolean;
  syncing: boolean;
  onSync: () => void;
  onCompose: () => void;
  onAddAccount: () => void;
  /** Rendered inside the mobile sheet: fill it, drop any outer border, offer a close. */
  inSheet?: boolean;
  onClose?: (() => void) | undefined;
}

const ROLE_ICONS: Record<MailRole, LucideIcon> = {
  inbox: Inbox,
  drafts: FileText,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
};

const ROW = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs";
const ROW_IDLE = "text-muted-foreground hover:bg-accent/60 hover:text-foreground";
const ROW_ACTIVE = "bg-accent text-foreground font-medium";

const INDENT_STEP = 12;

function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 px-2 pt-3 pb-1">
      <h3 className="console-label text-muted-foreground">{children}</h3>
      {action}
    </div>
  );
}

function PaneSkeleton() {
  return (
    <SkeletonRegion label="Loading folders" className="flex flex-col gap-1 px-2 py-3">
      {Array.from({ length: 7 }).map((_, index) => (
        <Skeleton
          key={index}
          className={cn("h-6 rounded-lg", index === 2 ? "w-3/4" : index === 5 ? "w-2/3" : "w-full")}
        />
      ))}
    </SkeletonRegion>
  );
}

export function MailFolderPane({
  mailboxes,
  selection,
  onSelect,
  tagFilter,
  onTagFilterChange,
  loading,
  syncing,
  onSync,
  onCompose,
  onAddAccount,
  inSheet = false,
  onClose,
}: MailFolderPaneProps) {
  // Only what the user folded away is stored; untouched rows keep their default.
  const [closedAccounts, setClosedAccounts] = useState<Record<string, boolean>>({});
  const [closedFolders, setClosedFolders] = useState<Record<string, boolean>>({});

  const selectedAccountId = selection.kind === "folder" ? selection.accountId : null;
  const accountOpen = (account: MailAccountMailboxes) => {
    const closed = closedAccounts[account.id];
    if (closed !== undefined) return !closed;
    // The account holding the current folder opens; several accounts start folded.
    return account.id === selectedAccountId || mailboxes.accounts.length < 2;
  };

  const folderOpen = (key: string) => !(closedFolders[key] ?? false);

  const toggleAccount = (account: MailAccountMailboxes) => {
    const open = accountOpen(account);
    setClosedAccounts((current) => ({ ...current, [account.id]: open }));
  };

  const toggleFolder = (key: string) => {
    setClosedFolders((current) => ({ ...current, [key]: !current[key] }));
  };

  const folderRows = (accountId: string, nodes: MailFolderNode[]): ReactNode =>
    nodes.map((node) => {
      const key = `${accountId}:${node.path}`;
      const selected = sameSelection(selection, {
        kind: "folder",
        accountId,
        path: node.path,
      });
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && folderOpen(key);

      return (
        <div key={node.path}>
          <div
            className={cn(
              "flex items-center gap-0.5 rounded-lg pr-1.5 transition-colors",
              selected ? "bg-accent" : "hover:bg-accent/60",
            )}
            style={{ paddingLeft: 6 + node.depth * INDENT_STEP }}
          >
            {hasChildren ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground shrink-0"
                aria-label={`${expanded ? "Collapse" : "Expand"} ${node.name}`}
                aria-expanded={expanded}
                onClick={() => toggleFolder(key)}
              >
                <ChevronRight
                  className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")}
                  aria-hidden
                />
              </Button>
            ) : (
              <span className="w-6 shrink-0" aria-hidden />
            )}
            <button
              type="button"
              onClick={() => onSelect({ kind: "folder", accountId, path: node.path })}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-xs",
                selected
                  ? "text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {node.unread > 0 && (
                <span className="shrink-0 text-xs font-semibold tabular-nums">{node.unread}</span>
              )}
            </button>
          </div>
          <HeightReveal open={expanded}>{folderRows(accountId, node.children)}</HeightReveal>
        </div>
      );
    });

  const showEmpty = !loading && mailboxes.accounts.length === 0;

  return (
    <GlassPanel
      className={cn(
        "flex h-full min-w-0 flex-col overflow-hidden",
        inSheet && "rounded-none border-0",
      )}
    >
      <div className="border-border/40 flex shrink-0 items-center gap-1 border-b p-2">
        <Button size="sm" className="h-8 min-w-0 flex-1 gap-1.5 px-2.5" onClick={onCompose}>
          <MailPlus className="h-3.5 w-3.5" aria-hidden />
          <span className="truncate">New message</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onSync}
          disabled={syncing}
          aria-label="Sync mail"
          aria-busy={syncing}
          title="Sync mail"
        >
          {syncing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onAddAccount}
          aria-label="Add account"
          title="Add account"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
        </Button>
        {onClose && (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close folders">
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
        {loading && mailboxes.accounts.length === 0 ? (
          <PaneSkeleton />
        ) : showEmpty ? (
          <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
            <Mail className="text-muted-foreground h-5 w-5" aria-hidden />
            <p className="text-muted-foreground text-xs">No mailboxes yet</p>
            <Button size="sm" variant="secondary" className="h-8" onClick={onAddAccount}>
              Add account
            </Button>
          </div>
        ) : (
          <>
            {mailboxes.unified.length > 0 && (
              <section aria-label="Unified folders">
                <SectionLabel>Unified folders</SectionLabel>
                {mailboxes.unified.map((mailbox) => {
                  const Icon = ROLE_ICONS[mailbox.role];
                  const selected = sameSelection(selection, {
                    kind: "unified",
                    role: mailbox.role,
                  });
                  return (
                    <button
                      key={mailbox.role}
                      type="button"
                      onClick={() => onSelect({ kind: "unified", role: mailbox.role })}
                      aria-current={selected ? "page" : undefined}
                      className={cn(ROW, selected ? ROW_ACTIVE : ROW_IDLE)}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{roleLabel(mailbox.role)}</span>
                      {mailbox.unread > 0 && (
                        <span className="shrink-0 text-xs font-semibold tabular-nums">
                          {mailbox.unread}
                        </span>
                      )}
                      <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                        {mailbox.total}
                      </span>
                    </button>
                  );
                })}
              </section>
            )}

            {mailboxes.accounts.map((account) => {
              const expanded = accountOpen(account);
              return (
                <section key={account.id} aria-label={account.email} className="mt-1">
                  <div className="flex items-center gap-1 pr-1.5">
                    <button
                      type="button"
                      onClick={() => toggleAccount(account)}
                      aria-expanded={expanded}
                      className={cn(ROW, "gap-1.5 px-1", ROW_IDLE, "font-medium")}
                    >
                      <ChevronRight
                        className={cn(
                          "h-3 w-3 shrink-0 transition-transform",
                          expanded && "rotate-90",
                        )}
                        aria-hidden
                      />
                      <AtSign className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{account.email}</span>
                    </button>
                    {account.lastSyncError && (
                      <span
                        role="img"
                        aria-label="Last sync failed"
                        title={account.lastSyncError}
                        className="shrink-0"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-500" aria-hidden />
                      </span>
                    )}
                  </div>
                  <HeightReveal open={expanded}>
                    {folderRows(account.id, account.folders)}
                  </HeightReveal>
                </section>
              );
            })}

            {mailboxes.tags.length > 0 && (
              <section aria-label="Tags" className="mt-1">
                <SectionLabel
                  action={
                    tagFilter ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground h-6"
                        onClick={() => onTagFilterChange(null)}
                      >
                        Clear
                      </Button>
                    ) : undefined
                  }
                >
                  Tags
                </SectionLabel>
                {mailboxes.tags.map((tag) => {
                  const active = tagFilter === tag.name;
                  return (
                    <button
                      key={tag.name}
                      type="button"
                      onClick={() => onTagFilterChange(active ? null : tag.name)}
                      aria-pressed={active}
                      className={cn(ROW, active ? ROW_ACTIVE : ROW_IDLE)}
                    >
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full bg-current",
                          getTagColor(tag.name),
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">{tag.name}</span>
                      <span className="text-muted-foreground shrink-0 text-[11px] tabular-nums">
                        {tag.count}
                      </span>
                    </button>
                  );
                })}
              </section>
            )}
          </>
        )}
      </div>
    </GlassPanel>
  );
}
