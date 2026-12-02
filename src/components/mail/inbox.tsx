"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { fetchJson, patchJson, postJson } from "@/lib/http";
import { emailSyncEndpoint } from "@/lib/email/sync-target";
import { MAIL_ROLES, flattenFolders, selectionLabel } from "@/lib/email/mailbox-tree";
import { useIsMobile } from "@/hooks/use-mobile";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { MailFolderPane } from "./mail-folder-pane";
import { MailThreadList } from "./mail-thread-list";
import { EmailDetailPanel } from "./email-detail-panel";
import { EmailDetailSheet } from "./email-detail-sheet";
import { ComposeDialog } from "./compose-dialog";
import type {
  EmailMessageDetail,
  MailDraft,
  MailRole,
  MailThread,
  MailboxesResponse,
  MailboxSelection,
} from "./types";

/** Conversations per page. A thread holds several messages, so this is not the message count. */
const THREAD_PAGE_SIZE = 30;

/** How many read flags one opened conversation pushes back to the server. */
const READ_PUSH_LIMIT = 25;

/** The mailboxes a selection names, as both the list and the reader ask for them. */
function selectionQuery(
  selection: MailboxSelection,
  scopedAccountId: string | null,
): URLSearchParams {
  const params = new URLSearchParams();
  if (selection.kind === "folder") {
    params.set("accountId", selection.accountId);
    params.set("folder", selection.path);
  } else {
    params.set("mailbox", selection.role);
    if (scopedAccountId) params.set("accountId", scopedAccountId);
  }
  return params;
}

/** The route that answers with one conversation, read out of the same mailboxes as the list. */
function readThread(key: string, scope: URLSearchParams) {
  const params = new URLSearchParams(scope);
  params.set("key", key);
  return fetchJson<{ messages: EmailMessageDetail[] }>(`/api/email/thread?${params}`);
}

/** A `?mailbox=` value, or null when the URL carries none we know. */
function parseRole(value: string | null): MailRole | null {
  return MAIL_ROLES.find((role) => role === value) ?? null;
}

export function Inbox({ onAddAccount }: { onAddAccount: () => void }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const isMobile = useIsMobile();

  const urlRole = parseRole(searchParams.get("mailbox"));
  const urlAccountId = searchParams.get("accountId");
  const urlFolder = searchParams.get("folder");
  const urlThreadKey = searchParams.get("thread");

  // An exact folder needs the account that owns it; anything else is a role
  // gathered across the accounts in scope.
  const selection: MailboxSelection = useMemo(
    () =>
      urlFolder && urlAccountId
        ? { kind: "folder", accountId: urlAccountId, path: urlFolder }
        : { kind: "unified", role: urlRole ?? "inbox" },
    [urlFolder, urlAccountId, urlRole],
  );
  const scopedAccountId = selection.kind === "folder" ? null : urlAccountId;

  const [mailboxes, setMailboxes] = useState<MailboxesResponse | null>(null);
  const [threads, setThreads] = useState<MailThread[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const [syncing, setSyncing] = useState(false);
  /** The draft being sent from the reader, so its button says so. */
  const [sendingDraft, setSendingDraft] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(urlThreadKey);
  const [threadMessages, setThreadMessages] = useState<EmailMessageDetail[] | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [readerOpen, setReaderOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDraft, setComposeDraft] = useState<MailDraft | null>(null);

  const offsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const loadThreadsRef = useRef<((append: boolean) => Promise<void>) | null>(null);
  /** The last list request asked for, so a slow answer cannot land on a newer view. */
  const listRequestRef = useRef(0);

  // ─── Data loading ────────────────────────────────────────────────────────

  const loadMailboxes = useCallback(async () => {
    try {
      const data = await fetchJson<MailboxesResponse>("/api/email/mailboxes");
      setMailboxes(data);
    } catch (err) {
      console.error("Failed to load mailboxes:", err);
    }
  }, []);

  const loadThreads = useCallback(
    async (append: boolean) => {
      const request = ++listRequestRef.current;
      if (append) setLoadingMore(true);
      else {
        setLoading(true);
        offsetRef.current = 0;
      }

      const params = selectionQuery(selection, scopedAccountId);
      params.set("limit", String(THREAD_PAGE_SIZE));
      params.set("offset", String(append ? offsetRef.current : 0));
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (tagFilter) params.set("tag", tagFilter);

      try {
        const data = await fetchJson<{ threads: MailThread[]; hasMore: boolean }>(
          `/api/email/threads?${params}`,
        );
        if (request !== listRequestRef.current) return;
        setThreads((prev) => (append ? [...prev, ...data.threads] : data.threads));
        setHasMore(data.hasMore);
        offsetRef.current = append ? offsetRef.current + data.threads.length : data.threads.length;
      } catch (err) {
        if (request !== listRequestRef.current) return;
        console.error("Failed to load conversations:", err);
        toast.error("Failed to load mail");
      } finally {
        if (request === listRequestRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [selection, scopedAccountId, debouncedSearch, tagFilter],
  );

  useEffect(() => {
    loadThreadsRef.current = loadThreads;
  }, [loadThreads]);

  const loadMore = useCallback(() => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    loadThreadsRef.current?.(true).finally(() => {
      loadingMoreRef.current = false;
    });
  }, []);

  const refresh = useCallback(async () => {
    await Promise.all([loadMailboxes(), loadThreads(false)]);
  }, [loadMailboxes, loadThreads]);

  // ─── Navigation ──────────────────────────────────────────────────────────

  /** Put a mailbox and an open conversation in the URL, so a reload keeps them. */
  const navigate = useCallback(
    (next: { selection?: MailboxSelection; scope?: string | null; thread?: string | null }) => {
      const target = next.selection ?? selection;
      const params = new URLSearchParams();

      if (target.kind === "folder") {
        params.set("accountId", target.accountId);
        params.set("folder", target.path);
      } else {
        if (target.role !== "inbox") params.set("mailbox", target.role);
        const scope = next.scope !== undefined ? next.scope : scopedAccountId;
        if (scope) params.set("accountId", scope);
      }
      if (next.thread) params.set("thread", next.thread);

      router.replace(`/dashboard/mail?${params}`, { scroll: false });
    },
    [selection, scopedAccountId, router],
  );

  const selectMailbox = useCallback(
    (next: MailboxSelection) => {
      setSelectedKey(null);
      setThreadMessages(null);
      setReaderOpen(false);
      setFoldersOpen(false);
      navigate({ selection: next, scope: null, thread: null });
    },
    [navigate],
  );

  // ─── Conversation ────────────────────────────────────────────────────────

  const markThreadRead = useCallback(
    async (key: string, messages: EmailMessageDetail[]) => {
      const unread = messages.filter((message) => !message.isRead);
      if (unread.length === 0) return;
      const pushed = unread.slice(0, READ_PUSH_LIMIT);
      const pushedIds = new Set(pushed.map((message) => message.id));

      setThreadMessages((prev) =>
        prev
          ? prev.map((message) =>
              pushedIds.has(message.id) ? { ...message, isRead: true } : message,
            )
          : prev,
      );
      setThreads((prev) =>
        prev.map((thread) =>
          thread.key === key ? { ...thread, unreadCount: unread.length - pushed.length } : thread,
        ),
      );

      await Promise.all(
        pushed.map((message) =>
          patchJson(`/api/email/messages/${message.id}`, { isRead: true }).catch((err) => {
            console.error("Failed to mark a message as read:", err);
          }),
        ),
      );
      // The pane's unread counts come from the server, so they are asked again.
      void loadMailboxes();
    },
    [loadMailboxes],
  );

  const openThread = useCallback(
    async (thread: MailThread) => {
      setSelectedKey(thread.key);
      setThreadMessages(null);
      setLoadingThread(true);
      navigate({ thread: thread.key });

      try {
        const data = await readThread(thread.key, selectionQuery(selection, scopedAccountId));
        setThreadMessages(data.messages);
        void markThreadRead(thread.key, data.messages);
      } catch (err) {
        console.error("Failed to open the conversation:", err);
        toast.error("Failed to open the conversation");
      } finally {
        setLoadingThread(false);
      }

      if (isMobile) setReaderOpen(true);
    },
    [isMobile, markThreadRead, navigate, selection, scopedAccountId],
  );

  /** Read the open conversation again after the mail in it changed. */
  const reloadThread = useCallback(
    async (key: string) => {
      try {
        const data = await readThread(key, selectionQuery(selection, scopedAccountId));
        setThreadMessages(data.messages);
      } catch (err) {
        // Nothing of it is left in these folders, so the reader goes with the row.
        console.error("Failed to reopen the conversation:", err);
        setThreadMessages(null);
        setSelectedKey(null);
        setReaderOpen(false);
        navigate({ thread: null });
      }
    },
    [navigate, selection, scopedAccountId],
  );

  // A conversation named in the URL opens once the list that holds it is in.
  useEffect(() => {
    if (!urlThreadKey || selectedKey !== urlThreadKey || threadMessages || loadingThread) return;
    const thread = threads.find((candidate) => candidate.key === urlThreadKey);
    if (thread) void openThread(thread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlThreadKey, threads]);

  const toggleStar = useCallback(
    async (thread: MailThread) => {
      const isStarred = !thread.isStarred;
      // A conversation is starred while any of its messages is, so an open one
      // is starred whole; a closed one answers with the message the list showed.
      const open = threadMessages?.some((message) => message.id === thread.lastMessageId) ?? false;
      const ids = open
        ? (threadMessages ?? []).map((message) => message.id)
        : [thread.lastMessageId];

      setThreads((prev) =>
        prev.map((candidate) =>
          candidate.key === thread.key ? { ...candidate, isStarred } : candidate,
        ),
      );
      setThreadMessages((prev) =>
        prev
          ? prev.map((message) => (ids.includes(message.id) ? { ...message, isStarred } : message))
          : prev,
      );

      try {
        await Promise.all(ids.map((id) => patchJson(`/api/email/messages/${id}`, { isStarred })));
      } catch (err) {
        console.error("Failed to change the star:", err);
        toast.error("Failed to update the star");
        setThreads((prev) =>
          prev.map((candidate) =>
            candidate.key === thread.key ? { ...candidate, isStarred: !isStarred } : candidate,
          ),
        );
        setThreadMessages((prev) =>
          prev
            ? prev.map((message) =>
                ids.includes(message.id) ? { ...message, isStarred: !isStarred } : message,
              )
            : prev,
        );
      }
    },
    [threadMessages],
  );

  // ─── Actions ─────────────────────────────────────────────────────────────

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const accountId = selection.kind === "folder" ? selection.accountId : scopedAccountId;
      const result = await fetchJson<SyncResult>(emailSyncEndpoint(accountId), { method: "POST" });
      const added = addedMessages(result);
      if (foldersFailed(result)) {
        toast.warning(
          added > 0 ? `Synced, ${added} new, some folders failed` : "Some folders failed",
        );
      } else {
        toast.success(added > 0 ? `Synced, ${added} new` : "Mail is up to date");
      }
      await refresh();
    } catch (err) {
      console.error("Failed to sync the mail accounts:", err);
      toast.error("Failed to sync");
    } finally {
      setSyncing(false);
    }
  }, [selection, scopedAccountId, refresh]);

  const handleMarkAllRead = useCallback(async () => {
    const params = new URLSearchParams();
    if (selection.kind === "folder") {
      params.set("accountId", selection.accountId);
      params.set("folder", selection.path);
    } else {
      params.set("mailbox", selection.role);
      if (scopedAccountId) params.set("accountId", scopedAccountId);
    }
    if (tagFilter) params.set("tag", tagFilter);

    try {
      await patchJson(`/api/email/messages/mark-all-read?${params}`, {});
      setThreads((prev) => prev.map((thread) => ({ ...thread, unreadCount: 0 })));
      await refresh();
    } catch (err) {
      console.error("Failed to mark the mailbox as read:", err);
      toast.error("Failed to mark mail as read");
    }
  }, [selection, scopedAccountId, tagFilter, refresh]);

  /** Rewrite a message's tags, since the message's own PATCH owns that column. */
  const writeTags = useCallback(
    async (messageId: string, next: (tags: string[]) => string[]) => {
      const message = threadMessages?.find((candidate) => candidate.id === messageId);
      if (!message) return;
      const tags = next(message.tags);

      setThreadMessages((prev) =>
        prev
          ? prev.map((candidate) =>
              candidate.id === messageId ? { ...candidate, tags } : candidate,
            )
          : prev,
      );

      try {
        await patchJson(`/api/email/messages/${messageId}`, { tags });
        await Promise.all([loadThreads(false), loadMailboxes()]);
      } catch (err) {
        console.error("Failed to change the message's tags:", err);
        toast.error("Failed to update tags");
        setThreadMessages((prev) =>
          prev
            ? prev.map((candidate) =>
                candidate.id === messageId ? { ...candidate, tags: message.tags } : candidate,
              )
            : prev,
        );
      }
    },
    [threadMessages, loadThreads, loadMailboxes],
  );

  const handleAddTag = useCallback(
    (messageId: string, tag: string) => {
      const trimmed = tag
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "");
      if (!trimmed) return;
      void writeTags(messageId, (tags) => (tags.includes(trimmed) ? tags : [...tags, trimmed]));
    },
    [writeTags],
  );

  const handleRemoveTag = useCallback(
    (messageId: string, tag: string) => {
      void writeTags(messageId, (tags) => tags.filter((candidate) => candidate !== tag));
    },
    [writeTags],
  );

  const startCompose = useCallback(() => {
    setComposeDraft(null);
    setComposeOpen(true);
  }, []);

  /** Send a draft as it stands, straight from the reader. */
  const sendDraft = useCallback(
    async (message: EmailMessageDetail) => {
      const openKey = selectedKey;
      setSendingDraft(message.id);
      try {
        await postJson(`/api/email/drafts/${message.id}/send`, {});
        toast.success("Draft sent");
        void refresh();
        // The draft is gone from these folders, so what the reader shows is stale.
        if (openKey) await reloadThread(openKey);
      } catch (err) {
        console.error("Failed to send the draft:", err);
        toast.error(err instanceof Error ? err.message : "Failed to send the draft");
      } finally {
        setSendingDraft(null);
      }
    },
    [refresh, reloadThread, selectedKey],
  );

  /** Reopen a draft that sits in the account's Drafts folder in the composer. */
  const editDraft = useCallback(async (message: EmailMessageDetail) => {
    try {
      const data = await fetchJson<{ draft: MailDraft }>(`/api/email/drafts/${message.id}`);
      setComposeDraft(data.draft);
      setComposeOpen(true);
    } catch (err) {
      console.error("Failed to open the draft:", err);
      toast.error("Failed to open the draft");
    }
  }, []);

  // ─── Effects ─────────────────────────────────────────────────────────────

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    void loadMailboxes();
  }, [loadMailboxes]);

  // Adding an account happens in a sheet on the page above, and the pane's
  // folders only exist once the account does.
  useEffect(() => {
    const onRefresh = () => void refresh();
    window.addEventListener("mail:refresh", onRefresh);
    return () => window.removeEventListener("mail:refresh", onRefresh);
  }, [refresh]);

  useEffect(() => {
    setSelectedKey(null);
    setThreadMessages(null);
    loadThreadsRef.current?.(false);
    // The mailbox, search and tag are what a page belongs to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection.kind, selectionKey(selection), debouncedSearch, tagFilter]);

  // ─── Render ──────────────────────────────────────────────────────────────

  const accounts = useMemo(
    () => (mailboxes?.accounts ?? []).map((account) => ({ id: account.id, email: account.email })),
    [mailboxes],
  );
  const allTags = useMemo(() => mailboxes?.tags ?? [], [mailboxes]);
  const mailboxLabel = selectionLabel(selection);
  /** What the selected mailbox holds, counted by the folder pane rather than by the page. */
  const totals = useMemo(() => {
    if (!mailboxes) return { messages: 0, unread: 0 };
    if (selection.kind === "unified" && !scopedAccountId) {
      const role = mailboxes.unified.find((mailbox) => mailbox.role === selection.role);
      return { messages: role?.total ?? 0, unread: role?.unread ?? 0 };
    }
    const accountId = selection.kind === "folder" ? selection.accountId : scopedAccountId;
    const account = mailboxes.accounts.find((candidate) => candidate.id === accountId);
    const path =
      selection.kind === "folder" ? selection.path : (account?.special[selection.role] ?? null);
    const folder = path
      ? flattenFolders(account?.folders ?? []).find((node) => node.path === path)
      : undefined;
    return { messages: folder?.total ?? 0, unread: folder?.unread ?? 0 };
  }, [mailboxes, scopedAccountId, selection]);

  const folderPane = (inSheet: boolean) => (
    <MailFolderPane
      mailboxes={mailboxes ?? { accounts: [], unified: [], tags: [] }}
      selection={selection}
      onSelect={selectMailbox}
      tagFilter={tagFilter}
      onTagFilterChange={setTagFilter}
      loading={!mailboxes}
      syncing={syncing}
      onSync={handleSync}
      onCompose={startCompose}
      onAddAccount={onAddAccount}
      inSheet={inSheet}
      onClose={inSheet ? () => setFoldersOpen(false) : undefined}
    />
  );

  return (
    <div className="flex h-full min-h-0 gap-3">
      <aside className="hidden min-h-0 shrink-0 lg:flex lg:w-60">{folderPane(false)}</aside>

      <div className="flex min-h-0 w-full shrink-0 flex-col md:w-96">
        <MailThreadList
          threads={threads}
          accounts={accounts}
          mailboxLabel={mailboxLabel}
          unified={selection.kind === "unified" && !scopedAccountId}
          loading={loading}
          loadingMore={loadingMore}
          hasMore={hasMore}
          selectedKey={selectedKey}
          search={search}
          onSearchChange={setSearch}
          syncing={syncing}
          totals={totals}
          onSelect={openThread}
          onToggleStar={toggleStar}
          onLoadMore={loadMore}
          onSync={handleSync}
          onMarkAllRead={handleMarkAllRead}
          onCompose={startCompose}
          onOpenFolders={() => setFoldersOpen(true)}
        />
      </div>

      <EmailDetailPanel
        messages={threadMessages}
        loading={loadingThread}
        allTags={allTags}
        onAddTag={handleAddTag}
        onRemoveTag={handleRemoveTag}
        onRefresh={refresh}
        onEditDraft={editDraft}
        onSendDraft={sendDraft}
        sendingDraft={sendingDraft}
      />

      <Sheet open={foldersOpen} onOpenChange={setFoldersOpen}>
        {/* The pane's own header carries the close, so the sheet lays none over it. */}
        <SheetContent side="left" showCloseButton={false} className="w-[300px] max-w-[85vw] p-0">
          {folderPane(true)}
        </SheetContent>
      </Sheet>

      <EmailDetailSheet
        open={readerOpen}
        onClose={() => setReaderOpen(false)}
        messages={threadMessages}
        loading={loadingThread}
        allTags={allTags}
        onAddTag={handleAddTag}
        onRemoveTag={handleRemoveTag}
        onRefresh={refresh}
        onEditDraft={editDraft}
        onSendDraft={sendDraft}
        sendingDraft={sendingDraft}
      />

      <ComposeDialog
        open={composeOpen}
        onOpenChange={setComposeOpen}
        draft={composeDraft}
        onChanged={() => void refresh()}
      />
    </div>
  );
}

/** What a sync answered: one account's counts, or one entry per account. */
interface SyncResult {
  newMessages?: number;
  errors?: string[];
  results?: Array<{ newMessages?: number; errors?: string[] }>;
}

/** The messages a sync added, over every account it ran for. */
function addedMessages(result: SyncResult): number {
  const entries = result.results ?? [result];
  return entries.reduce((sum, entry) => sum + (entry.newMessages ?? 0), 0);
}

/** Whether any folder of any account could not be synced. */
function foldersFailed(result: SyncResult): boolean {
  const entries = result.results ?? [result];
  return entries.some((entry) => (entry.errors?.length ?? 0) > 0);
}

/** A value that changes when the selected mailbox does. */
function selectionKey(selection: MailboxSelection): string {
  return selection.kind === "unified"
    ? `unified:${selection.role}`
    : `${selection.accountId}:${selection.path}`;
}
