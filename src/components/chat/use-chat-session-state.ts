"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { patchJson } from "@/lib/http";
import { broadcastChatsChanged } from "@/lib/chat/session-events";

/**
 * Session metadata state: title, model and thinking level, plus their
 * persistence. Extracted from ChatInterface so the component only
 * orchestrates messages/streaming while this hook owns the session settings.
 */

/** The chat that started this one, when this chat is a subagent. */
export interface SubagentParent {
  id: string;
  title: string;
  href: string;
  role: string | null;
}

interface SessionData {
  title?: string;
  subagentOf?: SubagentParent | null;
  modelProvider?: string | null;
  modelName?: string | null;
  defaultModel?: { provider: string; name: string } | null;
  thinkingLevel?: string;
  /** The chat is in the archive. A project chat then has no checkout to run in. */
  archived?: boolean;
  archivedReadOnly?: boolean;
}

const MODEL_PERSIST_DEBOUNCE_MS = 300;

export function useChatSessionState(sessionId: string) {
  const [sessionTitle, setSessionTitle] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [modelId, setModelId] = useState("");
  // What answers while the chat has no model of its own.
  const [defaultModelId, setDefaultModelId] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState("off");
  const [subagentOf, setSubagentOf] = useState<SubagentParent | null>(null);
  // An archived project chat lost its checkout, so it reads and never answers.
  const [archivedReadOnly, setArchivedReadOnly] = useState(false);

  // The title the lists outside this component are showing. A chat is named by
  // its first message, server-side, so the only way a sidebar learns about it
  // is this comparison: nothing here was clicked.
  const titleRef = useRef("");

  const applyTitle = useCallback((title: string) => {
    if (!title || title === titleRef.current) return;
    titleRef.current = title;
    setSessionTitle(title);
    broadcastChatsChanged();
  }, []);

  // ── Apply server session metadata (from GET /messages) ─────────────────
  // Syncing the prev refs here prevents the debounced persistence effect from
  // echoing server data straight back as a redundant PATCH after every reload.
  const prevModelIdRef = useRef(modelId);
  const prevThinkingLevelRef = useRef(thinkingLevel);
  // The pick the server last reported. A reload that still carries the pick we
  // already knew leaves a fresh local choice alone, and one that dropped it
  // (Default picked in another tab) clears ours.
  const serverModelIdRef = useRef("");

  // A partial payload (a title arriving from the send response) carries only
  // what it knows, so absent fields leave the state they name alone.
  const applySession = useCallback(
    (session?: SessionData) => {
      if (!session) return;
      // A reload after a run is when a fresh chat's auto title arrives, so the
      // sidebars follow without a request of their own.
      if (session.title) applyTitle(session.title);
      if ("subagentOf" in session) setSubagentOf(session.subagentOf ?? null);
      if ("archivedReadOnly" in session) setArchivedReadOnly(session.archivedReadOnly === true);
      if (session.modelProvider !== undefined || session.modelName !== undefined) {
        const modelStr =
          session.modelProvider && session.modelName
            ? `${session.modelProvider}/${session.modelName}`
            : "";
        if (modelStr !== serverModelIdRef.current) {
          serverModelIdRef.current = modelStr;
          setModelId(modelStr);
          prevModelIdRef.current = modelStr;
        }
      }
      if (session.defaultModel !== undefined) {
        setDefaultModelId(
          session.defaultModel
            ? `${session.defaultModel.provider}/${session.defaultModel.name}`
            : "",
        );
      }
      if (session.thinkingLevel) {
        setThinkingLevel(session.thinkingLevel);
        prevThinkingLevelRef.current = session.thinkingLevel;
      }
    },
    [applyTitle],
  );

  const saveTitle = useCallback(
    async (newTitle: string) => {
      const sanitized = newTitle.replace(/\0/g, "").slice(0, 50).trim();
      if (!sanitized) return;
      titleRef.current = sanitized;
      setSessionTitle(sanitized);
      setEditingTitle(false);
      try {
        await patchJson(`/api/chat/sessions/${sessionId}`, { title: sanitized });
        broadcastChatsChanged();
      } catch (err) {
        console.error("Failed to save session title:", err);
      }
    },
    [sessionId],
  );

  // ── Persist model/thinking changes (debounced) ─────────────────────────
  // IMPORTANT: this effect must be declared BEFORE the prev-ref sync effect
  // below. effects run in declaration order, and the sync would otherwise
  // mask the change before the debounce gets to compare against it.
  useEffect(() => {
    if (modelId === prevModelIdRef.current && thinkingLevel === prevThinkingLevelRef.current)
      return;

    const saveTimer = setTimeout(async () => {
      const [provider, ...modelParts] = modelId.split("/");
      try {
        await patchJson(`/api/chat/sessions/${sessionId}`, {
          // An empty pick is the chat following the model Settings names.
          modelProvider: modelId ? provider || undefined : null,
          modelName: modelId ? modelParts.join("/") || undefined : null,
          thinkingLevel,
        });
      } catch (err) {
        console.error("Failed to persist model/thinking settings:", err);
      }
    }, MODEL_PERSIST_DEBOUNCE_MS);
    return () => clearTimeout(saveTimer);
  }, [modelId, thinkingLevel, sessionId]);

  // Keep the prev refs in sync with the latest committed values (runs after
  // every render).
  useEffect(() => {
    prevModelIdRef.current = modelId;
    prevThinkingLevelRef.current = thinkingLevel;
  });

  return {
    sessionTitle,
    editingTitle,
    titleDraft,
    setTitleDraft,
    setEditingTitle,
    modelId,
    setModelId,
    defaultModelId,
    thinkingLevel,
    setThinkingLevel,
    subagentOf,
    archivedReadOnly,
    applySession,
    saveTitle,
  };
}
