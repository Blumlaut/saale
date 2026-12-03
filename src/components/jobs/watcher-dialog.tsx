"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Loader2, Play, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SetupSteps } from "@/components/shared/setup-steps";
import { fetchJson, patchJson, postJson } from "@/lib/http";
import { formatRelativeDate } from "@/lib/format";
import { formatModelReference, splitModelReference } from "@/lib/pi/model-ref";
import { getCronLabel } from "@/lib/jobs/cron-label";
import { THINKING_LEVEL_OPTIONS } from "@/lib/pi/thinking-levels";
import { broadcastChatsChanged } from "@/lib/chat/session-events";
import { ModelPicker } from "@/components/shared/model-picker";
import type { ScriptWatcher } from "@/types/shared";

/** The part of a conversation the target picker needs. */
interface ChatOption {
  id: string;
  title: string;
}

/** The part of a project the target picker needs. */
interface ProjectOption {
  id: string;
  name: string;
  slug: string;
}

interface WatcherDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
  watcher?: ScriptWatcher | null;
}

/** No conversation or project selected. */
const NO_SELECTION = "none";

/** The dialog's four answers, in the order a user settles them. */
const STEPS = ["Check", "Result", "Schedule", "Review"] as const;

const STEP_KEYS = ["check", "result", "schedule", "review"] as const;

type StepKey = (typeof STEP_KEYS)[number];

/** The question each step asks, in its heading. */
const STEP_DETAIL: Record<StepKey, { title: string; description: string }> = {
  check: {
    title: "What should it check?",
    description: "A script looks for something. The agent is only woken once there is news.",
  },
  result: {
    title: "What happens with the news?",
    description: "Where the agent answers, or who sends the message.",
  },
  schedule: {
    title: "How often does it look?",
    description: "The script runs on this schedule and costs no tokens.",
  },
  review: {
    title: "Ready to run",
    description: "One look at what this automation will do.",
  },
};

/** Where a fire goes, as the dialog offers it. */
const DELIVERY_OPTIONS = [
  {
    value: "chat",
    label: "A conversation",
    hint: "The agent answers there, in the chat's own history.",
  },
  {
    value: "none",
    label: "A run of its own",
    hint: "The agent runs without a chat and answers from its tools.",
  },
  {
    value: "silent",
    label: "The script sends it",
    hint: "No agent, no tokens. The script delivers the message.",
  },
  {
    value: "coder",
    label: "A project chat",
    hint: "The agent opens a chat in a project and works there.",
  },
];

const WORKTREE_MODE_OPTIONS = [
  { value: "per-fire", label: "A fresh worktree every fire" },
  { value: "sticky", label: "One chat and worktree for the whole thread" },
];

const THINKING_OPTIONS = THINKING_LEVEL_OPTIONS.map((option) => ({
  value: option.id,
  label: option.label,
}));

const STARTER_SCRIPT = `const seen = load('seen') ?? [];
const mails = await tools.mail_list({ folder: 'INBOX', limit: 20 });

const fresh = mails.filter((m) => !seen.includes(m.uid));
store('seen', [...seen, ...fresh.map((m) => m.uid)].slice(-200));

// Returning nothing means "no news". nobody is woken.
if (fresh.length === 0) return undefined;
return { count: fresh.length, subjects: fresh.map((m) => m.subject) };`;

/** What a test run says it would do, in words. */
const TEST_STATUS_LABELS: Record<string, string> = {
  fired: "Would report",
  idle: "Nothing to report",
  error: "Failed",
};

/** The result of one test run, shown under the script. */
interface TestResult {
  status: string;
  value?: unknown;
  reason?: string;
  output: string;
  durationMs: number;
  callCount: number;
}

/** A label, its control, and the line that explains it. */
function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  );
}

/** A setting that is on or off, with its label on the left. */
function SwitchRow({
  id,
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p>
      </div>
      <Switch id={id} className="mt-0.5" checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

/** One line of the review step. */
function ReviewRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="text-muted-foreground shrink-0 text-xs sm:w-28 sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

/**
 * Create or edit an automation, one question at a time.
 *
 * An automation runs unattended, so its form is a guided setup rather than one
 * long page: what it checks, where the news goes, how often it looks, then the
 * whole thing to read over. Every step only shows the fields its own answer
 * needs — a delivery choice reveals the fields under it and nothing else.
 */
export function WatcherDialog({ open, onOpenChange, onSuccess, watcher }: WatcherDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [script, setScript] = useState("");
  const [cronExpression, setCronExpression] = useState("*/10 * * * *");
  const [maxFires, setMaxFires] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState("default");
  const [deliver, setDeliver] = useState("chat");
  const [sessionId, setSessionId] = useState<string>(NO_SELECTION);
  const [projectId, setProjectId] = useState<string>(NO_SELECTION);
  const [worktreeMode, setWorktreeMode] = useState("per-fire");
  const [retentionMinutes, setRetentionMinutes] = useState("1440");
  // Canonical `provider:model`; empty means the user's default model.
  const [modelId, setModelId] = useState("");
  const [wakePrompt, setWakePrompt] = useState("");
  const [cooldownMinutes, setCooldownMinutes] = useState("0");
  const [enabled, setEnabled] = useState(true);

  const [step, setStep] = useState(1);
  const [chats, setChats] = useState<ChatOption[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEdit = Boolean(watcher);

  // Load the conversations and projects a watcher can report into, once per open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const [chatData, projectData] = await Promise.all([
          fetchJson<{ sessions: ChatOption[] }>("/api/chat/sessions"),
          fetchJson<{ projects: ProjectOption[] }>("/api/coder/projects"),
        ]);
        if (cancelled) return;
        setChats(chatData.sessions ?? []);
        setProjects(projectData.projects ?? []);
      } catch (err) {
        console.error("Failed to load automation delivery targets:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Seed the form from the watcher being edited, or a fresh one.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setTestResult(null);
    setStep(1);

    if (watcher) {
      setName(watcher.name);
      setDescription(watcher.description ?? "");
      setScript(watcher.script ?? "");
      setCronExpression(watcher.cronExpression ?? "");
      setDeliver(watcher.deliver);
      setSessionId(watcher.sessionId ?? NO_SELECTION);
      setProjectId(watcher.projectId ?? NO_SELECTION);
      setWorktreeMode(watcher.worktreeMode);
      setRetentionMinutes(String(watcher.retentionMinutes));
      setModelId(watcher.modelId ?? "");
      setWakePrompt(watcher.wakePrompt);
      setCooldownMinutes(String(watcher.cooldownMinutes));
      setMaxFires(watcher.maxFires == null ? "" : String(watcher.maxFires));
      setThinkingLevel(watcher.thinkingLevel);
      setEnabled(watcher.enabled);
    } else {
      setName("");
      setDescription("");
      setScript("");
      setCronExpression("*/10 * * * *");
      setDeliver("chat");
      setSessionId(NO_SELECTION);
      setProjectId(NO_SELECTION);
      setWorktreeMode("per-fire");
      setRetentionMinutes("1440");
      setModelId("");
      setWakePrompt("");
      setCooldownMinutes("0");
      setMaxFires("");
      setThinkingLevel("default");
      setEnabled(true);
    }
  }, [open, watcher]);

  const resolveTarget = useCallback(
    () => (sessionId === NO_SELECTION ? null : sessionId),
    [sessionId],
  );

  const resolveProject = useCallback(
    () => (projectId === NO_SELECTION ? null : projectId),
    [projectId],
  );

  // The picker speaks `provider/modelId`; the watcher stores `provider:modelId`.
  const pickerValue = useMemo(() => {
    const reference = splitModelReference(modelId);
    return reference ? `${reference.provider}/${reference.name}` : "";
  }, [modelId]);

  const handleModelChange = useCallback((value: string) => {
    const reference = splitModelReference(value);
    setModelId(reference ? (formatModelReference(reference.provider, reference.name) ?? "") : "");
  }, []);

  const chatItems = useMemo(
    () => [
      { value: NO_SELECTION, label: "Pick a conversation" },
      ...chats.map((chat) => ({ value: chat.id, label: chat.title })),
    ],
    [chats],
  );

  const projectItems = useMemo(
    () => [
      { value: NO_SELECTION, label: "Pick a project" },
      ...projects.map((project) => ({ value: project.id, label: project.name })),
    ],
    [projects],
  );

  const cronLabel = cronExpression.trim() ? getCronLabel(cronExpression.trim()) : "";
  const hasScript = script.trim().length > 0;
  const stepKey = STEP_KEYS[step - 1] ?? "check";

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const data = await postJson<{ outcome: TestResult }>("/api/automations", {
        preview: true,
        script,
        sessionId: resolveTarget(),
      });
      setTestResult(data.outcome);
    } catch (err) {
      console.error("Failed to test the automation script:", err);
      setError(err instanceof Error ? err.message : "The script could not be run.");
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name,
        description,
        script: script.trim() ? script : null,
        cronExpression: cronExpression.trim() || null,
        deliver,
        sessionId: resolveTarget(),
        projectId: resolveProject(),
        worktreeMode,
        retentionMinutes: Number(retentionMinutes) || 0,
        modelId: modelId || null,
        wakePrompt,
        cooldownMinutes: Number(cooldownMinutes) || 0,
        maxFires: maxFires.trim() ? Number(maxFires) : null,
        thinkingLevel,
        enabled,
      };

      if (watcher) {
        await patchJson(`/api/automations/${watcher.id}`, payload);
      } else {
        await postJson("/api/automations", payload);
      }

      // The chat lists mark the conversations a watcher rides along with.
      broadcastChatsChanged();
      onSuccess?.();
      onOpenChange(false);
    } catch (err) {
      console.error("Failed to save automation:", err);
      setError(err instanceof Error ? err.message : "Failed to save the automation.");
    } finally {
      setSaving(false);
    }
  };

  /** What still has to be answered before the dialog may move on. */
  const blockedBecause =
    stepKey === "check" && !name.trim()
      ? "Name the automation to continue."
      : stepKey === "result" && deliver === "chat" && sessionId === NO_SELECTION
        ? "Pick the conversation it reports into."
        : stepKey === "result" && deliver === "coder" && projectId === NO_SELECTION
          ? "Pick the project it dispatches into."
          : null;

  const canSave = !blockedBecause && name.trim().length > 0;

  const chatName = chats.find((chat) => chat.id === sessionId)?.title;
  const projectName = projects.find((project) => project.id === projectId)?.name;
  const deliveryHint = DELIVERY_OPTIONS.find((option) => option.value === deliver)?.hint;
  const detail = STEP_DETAIL[stepKey];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="pr-8">
            {isEdit ? `Edit ${watcher?.name}` : "New automation"}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Change what it checks, where the news goes, or how often it looks."
              : "Four short steps: what to check, what to do with it, and when."}
          </DialogDescription>
        </DialogHeader>

        <SetupSteps
          steps={STEPS}
          current={step}
          onSelect={(next) => {
            // Later steps can be read at any time; the ones that need an answer
            // are only reachable once it was given.
            if (next > 1 && !name.trim()) return;
            setStep(next);
          }}
        />

        <div className="space-y-1">
          <h3 className="text-sm font-medium">{detail.title}</h3>
          <p className="text-muted-foreground text-sm">{detail.description}</p>
        </div>

        <div className="max-h-[50vh] space-y-4 overflow-x-hidden overflow-y-auto pr-1">
          {stepKey === "check" && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Name" htmlFor="watcher-name">
                  <Input
                    id="watcher-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Watch the inbox"
                    maxLength={120}
                  />
                </Field>
                <Field label="Description" htmlFor="watcher-description">
                  <Input
                    id="watcher-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="What this automation is for"
                    maxLength={200}
                  />
                </Field>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="watcher-script">Script</Label>
                  <div className="flex items-center gap-1">
                    {!hasScript && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setScript(STARTER_SCRIPT)}
                      >
                        <Sparkles />
                        Starter script
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleTest()}
                      disabled={testing || !hasScript}
                    >
                      {testing ? <Loader2 className="animate-spin" /> : <Play />}
                      Test run
                    </Button>
                  </div>
                </div>
                <Textarea
                  id="watcher-script"
                  aria-label="Automation script"
                  value={script}
                  onChange={(event) => setScript(event.target.value)}
                  rows={9}
                  spellCheck={false}
                  placeholder="// Return something to report it."
                  className="max-h-72 min-h-36 font-mono text-xs whitespace-pre"
                />
                <p className="text-muted-foreground text-xs">
                  Return <code>undefined</code> when there is nothing to report, which is the usual
                  answer. Keep state between checks with <code>store()</code> and{" "}
                  <code>load()</code>. Leave it empty and every tick wakes the agent instead.
                </p>
              </div>

              {testResult && (
                <div className="bg-muted/40 flex flex-col gap-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium">
                      {TEST_STATUS_LABELS[testResult.status] ?? testResult.status}
                      {testResult.callCount > 0 && ` · ${testResult.callCount} tool calls`}
                    </span>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {testResult.durationMs} ms
                    </span>
                  </div>
                  {testResult.reason && (
                    <p className="text-destructive text-xs break-words whitespace-pre-wrap">
                      {testResult.reason}
                    </p>
                  )}
                  {testResult.value !== undefined && testResult.value !== null && (
                    <pre className="bg-background max-h-40 overflow-auto rounded-md border p-2 font-mono text-xs break-all whitespace-pre-wrap">
                      {JSON.stringify(testResult.value, null, 2)}
                    </pre>
                  )}
                  {testResult.output && (
                    <pre className="text-muted-foreground max-h-40 overflow-auto font-mono text-xs break-all whitespace-pre-wrap">
                      {testResult.output}
                    </pre>
                  )}
                </div>
              )}
            </>
          )}

          {stepKey === "result" && (
            <>
              <Field label="Where it goes" hint={deliveryHint}>
                <Select
                  items={DELIVERY_OPTIONS}
                  value={deliver}
                  onValueChange={(value) => setDeliver(value ?? "chat")}
                >
                  <SelectTrigger id="watcher-deliver" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DELIVERY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              {deliver === "chat" && (
                <Field
                  label="Conversation"
                  hint="The agent answers with that chat's tools and history."
                >
                  <Select
                    items={chatItems}
                    value={sessionId}
                    onValueChange={(value) => setSessionId(value ?? NO_SELECTION)}
                  >
                    <SelectTrigger aria-label="Conversation to answer in" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {chatItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}

              {deliver === "silent" && (
                <p className="text-muted-foreground text-xs">
                  Nothing is woken and no tokens are spent. The script sends the message itself with{" "}
                  <code>await tools.telegram_send({"{ message }"})</code>. What it returns is kept
                  as a note in the log.
                </p>
              )}

              {deliver === "coder" && (
                <>
                  <Field
                    label="Project"
                    hint="Each fire opens a chat in the project and works in its own worktree."
                  >
                    <Select
                      items={projectItems}
                      value={projectId}
                      onValueChange={(value) => setProjectId(value ?? NO_SELECTION)}
                    >
                      <SelectTrigger aria-label="Project to dispatch into" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {projectItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field
                      label="Worktree"
                      htmlFor="watcher-worktree"
                      hint={
                        worktreeMode === "sticky"
                          ? "Every fire continues in the same chat."
                          : "Every fire gets its own chat and branch."
                      }
                    >
                      <Select
                        items={WORKTREE_MODE_OPTIONS}
                        value={worktreeMode}
                        onValueChange={(value) => setWorktreeMode(value ?? "per-fire")}
                      >
                        <SelectTrigger id="watcher-worktree" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {WORKTREE_MODE_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>

                    <Field
                      label="Keep finished chats (minutes)"
                      htmlFor="watcher-retention"
                      hint="A per-fire chat goes once this has passed and its branch is pushed and clean."
                    >
                      <Input
                        id="watcher-retention"
                        type="number"
                        min={0}
                        value={retentionMinutes}
                        onChange={(event) => setRetentionMinutes(event.target.value)}
                      />
                    </Field>
                  </div>
                </>
              )}

              {deliver === "none" && (
                <p className="text-muted-foreground text-xs">
                  The agent runs on its own, with your tools and no conversation. Anything you hear
                  about has to come from those tools, for example{" "}
                  <code>await tools.telegram_send({"{ message }"})</code>.
                </p>
              )}

              {(deliver === "none" || deliver === "coder") && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Model" hint="Empty uses your default model.">
                    <ModelPicker
                      value={pickerValue}
                      onChange={handleModelChange}
                      placeholder="Your default model"
                      triggerClassName="w-full"
                      className="border-input h-9 w-full justify-between rounded-lg border px-2.5"
                    />
                  </Field>
                  <Field label="Thinking" htmlFor="watcher-thinking">
                    <Select
                      items={THINKING_OPTIONS}
                      value={thinkingLevel}
                      onValueChange={(value) => setThinkingLevel(value ?? "default")}
                    >
                      <SelectTrigger id="watcher-thinking" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {THINKING_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              )}

              {deliver !== "silent" && (
                <Field
                  label="What the agent should do"
                  htmlFor="watcher-wake"
                  hint="The script's returned value is included automatically."
                >
                  <Textarea
                    id="watcher-wake"
                    value={wakePrompt}
                    onChange={(event) => setWakePrompt(event.target.value)}
                    rows={3}
                    placeholder="Review what changed and tell me briefly what it means."
                  />
                </Field>
              )}
            </>
          )}

          {stepKey === "schedule" && (
            <>
              <SwitchRow
                id="watcher-enabled"
                label="Enabled"
                hint={enabled ? "Runs on this schedule." : "Paused until you turn it back on."}
                checked={enabled}
                onCheckedChange={setEnabled}
              />

              <Field
                label="Run every"
                htmlFor="watcher-cron"
                hint={
                  !cronExpression.trim()
                    ? "Empty means it only runs when you ask for a test run."
                    : cronLabel === cronExpression.trim()
                      ? "A five-field cron expression."
                      : `${cronLabel}.`
                }
              >
                <Input
                  id="watcher-cron"
                  value={cronExpression}
                  onChange={(event) => setCronExpression(event.target.value)}
                  placeholder="*/10 * * * *"
                  className="font-mono"
                />
              </Field>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label="Cooldown (minutes)"
                  htmlFor="watcher-cooldown"
                  hint="Shortest gap between two reports. 0 lets every one through."
                >
                  <Input
                    id="watcher-cooldown"
                    type="number"
                    min={0}
                    value={cooldownMinutes}
                    onChange={(event) => setCooldownMinutes(event.target.value)}
                  />
                </Field>

                <Field
                  label="Stop after (fires)"
                  htmlFor="watcher-max-fires"
                  hint="1 makes it a one-off. Empty keeps it running."
                >
                  <Input
                    id="watcher-max-fires"
                    type="number"
                    min={1}
                    value={maxFires}
                    onChange={(event) => setMaxFires(event.target.value)}
                    placeholder="No limit"
                  />
                </Field>
              </div>
            </>
          )}

          {stepKey === "review" && (
            <>
              <dl className="bg-muted border-border space-y-2.5 rounded-xl border p-3">
                <ReviewRow label="Name">
                  <span className="font-medium">{name}</span>
                  {description.trim() ? (
                    <span className="text-muted-foreground block text-xs">{description}</span>
                  ) : null}
                </ReviewRow>
                <ReviewRow label="Looks for">
                  {hasScript
                    ? "The script decides, and the agent is woken once it returns something."
                    : "Nothing is checked: every tick wakes the agent and spends tokens."}
                </ReviewRow>
                <ReviewRow label="Runs">
                  {cronExpression.trim()
                    ? cronLabel || cronExpression.trim()
                    : "Only when you run it by hand"}
                  {enabled ? "" : " · paused"}
                </ReviewRow>
                <ReviewRow label="Reports to">
                  {deliver === "chat" && (chatName ?? "A conversation")}
                  {deliver === "none" && "A run of its own, without a chat"}
                  {deliver === "silent" && "The script sends it"}
                  {deliver === "coder" && (projectName ?? "A project")}
                  {deliver === "coder" && (
                    <span className="text-muted-foreground block text-xs">
                      {WORKTREE_MODE_OPTIONS.find((option) => option.value === worktreeMode)?.label}
                    </span>
                  )}
                </ReviewRow>
                {deliver !== "silent" && (
                  <ReviewRow label="The agent">
                    {wakePrompt.trim() || "Follows the news the script returns."}
                  </ReviewRow>
                )}
                {(deliver === "none" || deliver === "coder") && (
                  <ReviewRow label="Model">
                    {modelId || "Your default model"}
                    {thinkingLevel !== "default" &&
                      ` · ${THINKING_OPTIONS.find((option) => option.value === thinkingLevel)?.label ?? thinkingLevel}`}
                  </ReviewRow>
                )}
                <ReviewRow label="Limits">
                  {maxFires.trim() ? `Stops after ${maxFires} fires` : "Runs until you stop it"}
                  {` · ${Number(cooldownMinutes) > 0 ? `${Number(cooldownMinutes)} min between reports` : "no cooldown"}`}
                </ReviewRow>
              </dl>

              {watcher?.lastTickAt && (
                <p className="text-muted-foreground text-xs">
                  Last checked {formatRelativeDate(watcher.lastTickAt)}
                  {watcher.lastFiredAt
                    ? `, last reported ${formatRelativeDate(watcher.lastFiredAt)}`
                    : ", nothing reported yet"}
                  .
                </p>
              )}
            </>
          )}
        </div>

        {error && (
          <p className="text-destructive text-xs break-words whitespace-pre-wrap">{error}</p>
        )}
        {blockedBecause && <p className="text-muted-foreground text-xs">{blockedBecause}</p>}

        <DialogFooter className="sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setStep((current) => Math.max(1, current - 1))}
            disabled={step === 1 || saving}
          >
            <ArrowLeft />
            Back
          </Button>

          {step < STEPS.length ? (
            <Button
              size="sm"
              onClick={() => setStep((current) => Math.min(STEPS.length, current + 1))}
              disabled={Boolean(blockedBecause)}
            >
              Next
              <ArrowRight />
            </Button>
          ) : (
            <Button size="sm" onClick={() => void handleSave()} disabled={saving || !canSave}>
              {saving && <Loader2 className="animate-spin" />}
              {isEdit ? "Save changes" : "Create automation"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
