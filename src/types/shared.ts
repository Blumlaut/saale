/** Shared domain types used across multiple components. */

import type { ToolPolicy } from "@/lib/pi/tool-infos";

// --- Email ---

export interface EmailAccount {
  id: string;
  email: string;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  enabled: boolean;
  lastSyncedAt?: string | null;
  /** Reason the last sync attempt failed; null once a sync succeeds. */
  lastSyncError?: string | null;
  lastSyncErrorAt?: string | null;
  messageCount?: number;
  folders?: string[];
}

// --- Contacts ---

export interface Contact {
  id: string;
  name: string;
  email: string;
  company: string | null;
  notes: string | null;
  lastSentAt: string | null;
}

// --- Jobs ---

export interface FieldDef {
  key: string;
  label: string;
  description?: string;
  type: "text" | "number" | "select" | "boolean";
  default?: unknown;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
}

export interface JobSchema {
  type: string;
  label: string;
  description: string;
  icon?: string;
  defaultCron?: string;
  usesAi?: boolean;
  fields: FieldDef[];
}

// --- Script Watchers ---

/** A poll job: runs a script on a schedule and does something with what it reports. */
export interface ScriptWatcher {
  id: string;
  name: string;
  description: string | null;
  /** Null when the automation has no gate and fires on every tick. */
  script: string | null;
  /** Null when the automation has no schedule and only runs by hand. */
  cronExpression: string | null;
  enabled: boolean;
  /** "chat" (answer in a conversation) | "none" (a run of its own) | "silent" (the script delivers it) | "coder" (a project). */
  deliver: string;
  sessionId: string | null;
  sessionTitle: string | null;
  /** The project a "coder" fire dispatches into. */
  projectId: string | null;
  projectName: string | null;
  /** "per-fire" | "sticky". */
  worktreeMode: string;
  /** Minutes a finished per-fire bot chat is kept. */
  retentionMinutes: number;
  wakePrompt: string;
  modelId: string | null;
  thinkingLevel: string;
  cooldownMinutes: number;
  /** Null when the automation has no fire limit. */
  maxFires: number | null;
  tickCount: number;
  fireCount: number;
  lastTickAt: string | null;
  lastFiredAt: string | null;
  lastError: string | null;
  lastValue: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One recorded tick of a watcher. */
export interface ScriptWatcherTick {
  id: string;
  /** "idle" | "fired" | "reported" | "cooldown" | "finished" | "blocked" | "error" */
  status: string;
  value: string | null;
  error: string | null;
  output: string | null;
  /** What the woken agent answered, when it had no chat to answer in. */
  answer: string | null;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  callCount: number;
  /** The tools the script called, so a tick says what delivered it. */
  toolNames?: string[];
  /** The chat this tick's fire was delivered into. */
  sessionId?: string | null;
  createdAt: string;
}

// --- Tasks ---

export interface Task {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: string | null;
  tags: string[];
  order: number;
  source: string;
  sourceEmailId: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// --- Calendar ---

export interface CalendarEvent {
  id: string;
  uid: string;
  calendarId: string;
  calendarName: string;
  calendarColor: string | null;
  summary: string;
  description: string | null;
  location: string | null;
  dtStart: string;
  dtEnd: string | null;
  allDay: boolean;
  source: string;
}

/** One calendar under an account, with how many events it holds. */
export interface CalendarAccountCalendar {
  id: string;
  name: string;
  color: string | null;
  enabled: boolean;
  remoteId?: string | null;
  lastSyncedAt?: string | null;
  eventCount: number;
}

/** A calendar account as the calendar API returns it, with the calendars under it. */
export interface CalendarAccountSummary {
  id: string;
  name: string;
  enabled: boolean;
  accountType?: string;
  serverUrl?: string | null;
  username?: string | null;
  lastSyncedAt?: string | null;
  calendars: CalendarAccountCalendar[];
}

// --- Plugins ---

/** How an approval policy is named in the controls that offer it. */
export const TOOL_POLICY_LABELS: Record<ToolPolicy, string> = {
  allow: "Allow",
  auto: "Auto",
  ask: "Ask",
  off: "Block",
};

/** A tool an installed plugin registers, as the Tools settings lists it. */
export interface PluginToolInfo {
  /** The name the model calls it by. */
  name: string;
  /** The plugin that registered it. */
  pluginId: string;
  pluginName: string;
  /** The tool's own description, first line. */
  description: string;
  /** The approval the gate resolves when the user set no policy of their own. */
  defaultPolicy: ToolPolicy;
}
