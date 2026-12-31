/**
 * Static catalog of all available tool names and descriptions.
 * Used by the settings UI to render per-tool policy selectors.
 * Client-safe. no server-only imports.
 *
 * MUST stay in sync with the actual tool definitions in src/lib/pi/tools/.
 */
import type { LucideIcon } from "lucide-react";
import { FilePen, FilePlus, FileText, Image as ImageIcon, Wand2, Wrench } from "lucide-react";
import { getToolCategory, type ToolCategoryKey, type ToolExposure } from "@/lib/pi/tool-categories";

export type ToolPolicy = "allow" | "auto" | "ask" | "off";

/** Whether a stored value is one of {@link ToolPolicy}. */
export function isToolPolicy(value: unknown): value is ToolPolicy {
  return value === "allow" || value === "auto" || value === "ask" || value === "off";
}

/**
 * The approval policies an admin can give a plugin's tools. "auto" is absent:
 * it only decides something for a tool with a command of its own to judge, and
 * no catalog says which plugin tools those are.
 */
export const PLUGIN_TOOL_POLICIES = ["allow", "ask", "off"] as const;
export type PluginToolPolicy = (typeof PLUGIN_TOOL_POLICIES)[number];

/** Whether a stored value is one of {@link PluginToolPolicy}. */
export function isPluginToolPolicy(value: unknown): value is PluginToolPolicy {
  return typeof value === "string" && (PLUGIN_TOOL_POLICIES as readonly string[]).includes(value);
}

/**
 * What "auto" decides from the call itself, rather than from a name-level rule:
 * - infra_exec and bash: the command. safe ones (ls, cat, grep…) run, risky ones
 *   (rm, echo >>, sudo…) ask.
 * - codemode: the script. it asks only when the script reaches a tool that
 *   would ask on its own, so a script that only reads costs no click.
 * - Every other tool: behaves like "allow".
 */

/** Pi's tool for running a script that calls other tools (see codemode-approval.ts). */
export const CODEMODE_TOOL_NAME = "codemode";

export interface ToolInfo {
  name: string;
  label: string;
  description: string;
  /**
   * The tool's own icon, for the tools that share a category but do different
   * work: a `write` and a `bash` in the same category would otherwise both wear
   * the category's icon. Falls back to the category icon, then the wrench.
   */
  icon?: LucideIcon;
  /**
   * Which tool category this tool belongs to. Omitted for a tool no category
   * owns (`codemode` is active whatever categories are enabled, so a category
   * toggle would not govern it); the settings UI lists those tools on their own.
   */
  category?: ToolCategoryKey;
  /** Default approval policy for new users. */
  defaultPolicy: ToolPolicy;
  /**
   * The call hands the user something to look at rather than reporting work: a
   * file the agent shared, a picture it rendered. The transcript shows it on
   * its own, and a script that reaches the tool still surfaces it (see
   * `nested-attachments.ts`).
   */
  attachment?: true;
  /**
   * How this tool reaches the model when the user has not changed its category.
   * Omitted means the category's own default (`TOOL_CATEGORIES[].defaultExposure`).
   *
   * Inside a `codemode` category this is the listing decision: `"codemode"` puts
   * the tool in the catalog the model reads, `"deferred"` keeps it callable from
   * a script but out of that catalog, so it has to be found with `searchTools`
   * (or named by the system prompt, which a few tools are).
   *
   * One tool per category is listed. its list tool when it has one, which is
   * enough for the model to see that the area exists and what is in it. Setters,
   * updaters and the narrower reads behind a list are found by searching, so the
   * catalog stays small enough to read in one glance.
   *
   * `__tests__/lib/pi/tool-catalog-drift.test.ts` requires every tool in a
   * `codemode` category to say which it is, and holds a category to one listed
   * tool, so neither the split nor the size can rot silently.
   */
  defaultExposure?: ToolExposure;
  /**
   * Human-readable summary template for tool call notifications.
   * Uses {argName} placeholders resolved from the tool's arguments.
   * Omit if the tool doesn't need a summary (e.g. no-op list tools).
   * @example "{command} on {id}"
   * @example "reading {filePath}"
   */
  summaryTemplate?: string;
}

export const ALL_TOOL_INFOS: ToolInfo[] = [
  // ── Agent (not a category of its own) ─────────────────────────────
  {
    name: CODEMODE_TOOL_NAME,
    label: "Script",
    description: "Run one script that calls several tools at once",
    // Active whenever the session can call tools, whichever categories are on,
    // so it is listed on its own rather than under a category switch.
    defaultPolicy: "auto",
  },

  // ── Terminal (Pi built-ins) ───────────────────────────────────────
  {
    name: "read",
    label: "Read",
    description: "Read file contents",
    category: "terminal",
    icon: FileText,
    defaultPolicy: "allow",
  },
  {
    name: "write",
    label: "Write",
    description: "Write content to a file",
    category: "terminal",
    icon: FilePlus,
    defaultPolicy: "ask",
  },
  {
    name: "edit",
    label: "Edit",
    description: "Edit a file with targeted replacements",
    category: "terminal",
    icon: FilePen,
    defaultPolicy: "ask",
  },
  {
    name: "bash",
    label: "Bash",
    description: "Execute shell commands",
    category: "terminal",
    defaultPolicy: "auto",
  },
  {
    name: "show_file",
    label: "Show File",
    description: "Show a file as an attachment",
    // Ships with the terminal bundle (it reads through Open Terminal) and is
    // only available when terminal is configured, so it belongs to this
    // category. which also keeps it declared rather than behind codemode.
    category: "terminal",
    defaultPolicy: "allow",
    attachment: true,
  },

  // ── Chat ──────────────────────────────────────────────────────────
  {
    name: "chat_search",
    label: "Search Chat History",
    description: "Search through chat history by query",
    category: "chatSearch",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "parent_chat",
    label: "Peek at Main Chat",
    description:
      "Read the first request and the latest turns of the main chat that started this side chat",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "chat_respond",
    label: "Respond in Chat",
    description: "Send a message into a chat and get its reply",
    category: "chatSearch",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "chat_create",
    label: "Start Chat",
    description: "Start a new chat and get its reply",
    category: "chatSearch",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "chat_delete",
    label: "Delete Chat",
    description: "Permanently delete a chat and its messages",
    category: "chatSearch",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Telegram ──────────────────────────────────────────────────────
  {
    name: "telegram_send",
    label: "Send Telegram Message",
    description: "Message the user on Telegram, or a group they added the bot to",
    category: "telegram",
    // Delivers to the user's own chat only, and is the one tool that can reach
    // them unattended (reminders run without an approval channel), so it must
    // not sit behind a prompt that nobody can answer.
    defaultPolicy: "allow",
    summaryTemplate: "Messaging on Telegram",
  },
  {
    name: "telegram_chats",
    label: "List Telegram Chats",
    description: "List the Telegram chats the agent can post to",
    category: "telegram",
    // Read-only, and the only way to learn a group's chat id, so it costs no
    // approval and has to be visible without a discovery step.
    defaultPolicy: "allow",
  },

  // ── Email ─────────────────────────────────────────────────────────
  {
    name: "mail_accounts",
    label: "List Email Accounts",
    description: "List connected email accounts",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_folders",
    label: "List Folders",
    description: "List folders for an email account",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_account_update",
    label: "Update Email Account",
    description: "Switch an email account on or off",
    category: "email",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "mail_folder_create",
    label: "Create Folder",
    description: "Create a folder on the mail server",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_folder_rename",
    label: "Rename Folder",
    description: "Rename a mail folder",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_folder_delete",
    label: "Delete Folder",
    description: "Delete a mail folder and its messages",
    category: "email",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "mail_empty_trash",
    label: "Empty Trash",
    description: "Delete every message in the trash folder",
    category: "email",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "mail_sync",
    label: "Sync Email Account",
    description: "Sync an email account to fetch new messages",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: "Syncing mailbox",
  },
  {
    name: "mail_list",
    label: "List Emails",
    description: "List emails with filters",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "mail_attachment_save",
    label: "Save Attachments",
    description: "Write a message's attachments into the workspace",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_read",
    label: "Read Email",
    description: "Read email content by ID",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_headers",
    label: "Read Email Headers",
    description: "Read the headers a message was delivered with",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_search",
    label: "Search Emails",
    description: "Search emails by query",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: 'Searching emails for "{query}"',
  },
  {
    name: "mail_send",
    label: "Send Email",
    description: "Send an email",
    category: "email",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "mail_draft",
    label: "Save Draft",
    description: "Write an email into the Drafts folder",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_tag",
    label: "Tag Email",
    description: "Add or remove tags from emails",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_move",
    label: "Move Email",
    description: "Move emails between folders",
    category: "email",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "mail_delete",
    label: "Delete Email",
    description: "Permanently delete emails",
    category: "email",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Contacts ─────────────────────────────────────────────────
  {
    name: "contacts_list",
    label: "List Contacts",
    description: "List the contact book",
    category: "contacts",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "contacts_search",
    label: "Search Contacts",
    description: "Search the contact book by name, email, or company",
    category: "contacts",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: 'Searching contacts for "{query}"',
  },
  {
    name: "contacts_create",
    label: "Create Contact",
    description: "Add a contact to the contact book",
    category: "contacts",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: 'Saving contact "{email}"',
  },
  {
    name: "contacts_update",
    label: "Update Contact",
    description: "Update a contact in the contact book",
    category: "contacts",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "contacts_delete",
    label: "Delete Contact",
    description: "Permanently delete a contact",
    category: "contacts",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Jobs ──────────────────────────────────────────────────────────
  {
    name: "job_list",
    label: "List Jobs",
    description: "List all configured jobs",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "job_types",
    label: "List Job Types",
    description: "List available job types and their schemas",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "job_logs",
    label: "Job Logs",
    description: "View recent run history for a job",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "model_list",
    label: "List Models",
    description: "List available AI models",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "job_create",
    label: "Create Job",
    description: "Create a new scheduled job",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "job_update",
    label: "Update Job",
    description: "Update an existing job",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "job_enable",
    label: "Enable/Disable Job",
    description: "Enable or disable a job",
    category: "jobs",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "job_run",
    label: "Run Job Now",
    description: "Trigger an immediate manual run of a job",
    category: "jobs",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "job_delete",
    label: "Delete Job",
    description: "Permanently delete a job",
    category: "jobs",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Calendar ──────────────────────────────────────────────────────
  {
    name: "calendar_list",
    label: "List Calendars",
    description: "List all connected calendars",
    category: "calendar",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "calendar_upcoming",
    label: "Upcoming Events",
    description: "List upcoming calendar events",
    category: "calendar",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "calendar_search",
    label: "Search Events",
    description: "Search calendar events by query",
    category: "calendar",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: 'Searching calendar for "{query}"',
  },
  {
    name: "calendar_create",
    label: "Create Event",
    description: "Create a calendar event",
    category: "calendar",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "calendar_update",
    label: "Update Event",
    description: "Update a calendar event",
    category: "calendar",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "calendar_delete",
    label: "Delete Event",
    description: "Delete a calendar event",
    category: "calendar",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Web ───────────────────────────────────────────────────────────
  {
    name: "web_search",
    label: "Web Search",
    description: "Search the web",
    category: "web",
    defaultPolicy: "allow",
    summaryTemplate: 'Searching web for "{query}"',
  },
  {
    name: "web_fetch",
    label: "Fetch URL",
    description: "Fetch a web page",
    category: "web",
    defaultPolicy: "allow",
    summaryTemplate: "Fetching {url}",
  },

  // ── Images ────────────────────────────────────────────────────────
  {
    name: "generate_image",
    label: "Generate Image",
    description: "Render an image from a prompt with the account's image model",
    icon: ImageIcon,
    category: "image",
    // Rendering costs money on every hosted provider, so it asks first.
    defaultPolicy: "ask",
    attachment: true,
    summaryTemplate: 'Rendering "{prompt}"',
  },
  {
    name: "edit_image",
    label: "Edit Image",
    description: "Change or combine workspace pictures with the account's image model",
    icon: Wand2,
    category: "image",
    defaultPolicy: "ask",
    attachment: true,
    summaryTemplate: 'Editing "{prompt}"',
  },

  // ── Memory ────────────────────────────────────────────────────────
  {
    name: "memory_index",
    label: "Memory Index",
    description: "List memory collections with sizes, tags and recent titles",
    category: "memory",
    defaultPolicy: "allow",
  },
  {
    name: "memory_search",
    label: "Search Memory",
    description: "Search saved memories",
    category: "memory",
    defaultPolicy: "allow",
    summaryTemplate: 'Searching memory for "{query}"',
  },
  {
    name: "memory_create",
    label: "Save Memory",
    description: "Save a durable fact or preference to memory",
    category: "memory",
    defaultPolicy: "allow",
    summaryTemplate: 'Saving memory "{title}"',
  },
  {
    name: "memory_update",
    label: "Update Memory",
    description: "Correct or extend an existing memory",
    category: "memory",
    defaultPolicy: "allow",
  },
  {
    name: "memory_delete",
    label: "Delete Memory",
    description: "Permanently delete a memory",
    category: "memory",
    defaultPolicy: "ask",
  },

  // ── Tasks ─────────────────────────────────────────────────────────
  {
    name: "task_create",
    label: "Create Task",
    description: "Create a new task",
    category: "tasks",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "task_update",
    label: "Update Task",
    description: "Update a task",
    category: "tasks",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "task_list_pending",
    label: "List Pending Tasks",
    description: "List pending and overdue tasks",
    category: "tasks",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "task_search",
    label: "Search Tasks",
    description: "Search tasks by query",
    category: "tasks",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "task_delete",
    label: "Delete Task",
    description: "Permanently delete a task",
    category: "tasks",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Automations ───────────────────────────────────────────────────
  {
    name: "automation_list",
    label: "List Automations",
    description: "List automations and their last outcome",
    category: "watchers",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "automation_get",
    label: "Read Automation",
    description: "Read one automation in full, script included",
    category: "watchers",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "automation_run",
    label: "Run Automation",
    // Spends what a real tick spends, so the user says yes first.
    description: "Run an automation once, now, and deliver what it does",
    category: "watchers",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },
  {
    name: "automation_ticks",
    label: "Automation Ticks",
    description: "Read an automation's recent ticks",
    category: "watchers",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "automation_test",
    label: "Test Automation Script",
    description: "Run an automation script once without scheduling it",
    category: "watchers",
    // Runs in a sandbox without recording a tick or waking anyone, so it is
    // safe to let the model exercise scripts on its own.
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "automation_create",
    label: "Create Automation",
    description: "Create scheduled work that wakes the agent",
    category: "watchers",
    // Spends nothing until its schedule comes round, and the user can stop it
    // from the Automations page.
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "automation_update",
    label: "Update Automation",
    description: "Change an automation's script, schedule or limits",
    category: "watchers",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "automation_delete",
    label: "Delete Automation",
    description: "Delete an automation and stop its ticks",
    category: "watchers",
    // Stopping work the user asked for, and reversible by creating it again.
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },

  // ── Infrastructure ────────────────────────────────────────────────
  {
    name: "infra_list_machines",
    label: "List Machines",
    description: "List registered remote machines",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "infra_notes_list",
    label: "List Machine Notes",
    description: "List notes for a machine",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: "Listing notes for {machineName}",
  },
  {
    name: "infra_notes_get",
    label: "Get Machine Note",
    description: "Get the full content of a note",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "infra_add_machine",
    label: "Add Machine",
    description: "Register a new remote machine",
    category: "infra",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Adding machine {name}",
  },
  {
    name: "infra_notes_upsert",
    label: "Upsert Machine Note",
    description: "Create or update a machine note",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: "Saving note on {machineName}",
  },
  {
    name: "infra_exec",
    label: "Execute Command",
    description: "Run a shell command on a remote machine",
    category: "infra",
    defaultPolicy: "auto",
    defaultExposure: "deferred",
    summaryTemplate: "Running {command} on {machineName}",
  },
  {
    name: "infra_read_file",
    label: "Read Remote File",
    description: "Read a file from a remote machine",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: "Reading {path} on {machineName}",
  },
  {
    name: "infra_write_file",
    label: "Write Remote File",
    description: "Write content to a file on a remote machine",
    category: "infra",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Writing to {path} on {machineName}",
  },
  {
    name: "infra_edit_file",
    label: "Edit Remote File",
    description: "Edit a file on a remote machine with targeted replacements",
    category: "infra",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Editing {path} on {machineName}",
  },
  {
    name: "infra_download_file",
    label: "Download Remote File",
    description: "Download a file from a remote machine into the workspace",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
    summaryTemplate: "Downloading {path} from {machineName}",
  },
  {
    name: "infra_upload_file",
    label: "Upload File",
    description: "Upload a file from the workspace to a remote machine",
    category: "infra",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Uploading to {path} on {machineName}",
  },
  {
    name: "infra_notes_delete",
    label: "Delete Machine Note",
    description: "Delete a machine note",
    category: "infra",
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "infra_remove_machine",
    label: "Remove Machine",
    description: "Remove a registered machine and all its notes",
    category: "infra",
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Removing machine {name}",
  },

  // ── Coder projects ────────────────────────────────────────────────
  {
    name: "project_list",
    label: "List Projects",
    description: "List the user's coder projects and the project this chat is in",
    category: "coder",
    // Read-only: an id to dispatch work with, nothing that changes.
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "project_chat_start",
    label: "Start Coding Chat",
    description: "Start a coding chat in a project and get its reply",
    category: "coder",
    // A coding chat runs shell commands in a checkout, so it starts on approval.
    defaultPolicy: "ask",
    defaultExposure: "deferred",
  },

  // ── Subagents ─────────────────────────────────────────────────────
  {
    name: "subagent",
    label: "Subagent",
    description: "Hand a task to a child chat that works on its own and reports back",
    category: "subagent",
    // A launch is one child run with its own tools and its own budget, so the
    // user decides once whether this chat may spend it.
    defaultPolicy: "ask",
    summaryTemplate: "{role} subagent: {task}",
  },
  {
    name: "subagent_send",
    label: "Message Subagent",
    description: "Send a follow-up message to a subagent this chat started",
    category: "subagent",
    // Another model run on the child, like the launch.
    defaultPolicy: "ask",
    summaryTemplate: 'Messaging a subagent: "{message}"',
  },
  {
    name: "subagent_read",
    label: "Read Subagent",
    description: "Read a subagent's latest answer and what it is doing now",
    category: "subagent",
    // Reading a child this chat started costs nothing and changes nothing.
    defaultPolicy: "allow",
  },

  // ── Settings ──────────────────────────────────────────────────────
  {
    name: "settings_list",
    label: "List Settings",
    description: "List Saale settings and their current values",
    category: "settings",
    defaultPolicy: "allow",
    defaultExposure: "codemode",
  },
  {
    name: "project_settings_get",
    label: "Read Project Settings",
    description: "Read a coder project's env files and setup script",
    category: "settings",
    // Reading is safe to do unprompted. Changing it is not.
    defaultPolicy: "allow",
    defaultExposure: "deferred",
  },
  {
    name: "project_settings_set",
    label: "Change Project Settings",
    description: "Change a coder project's env files and setup script",
    category: "settings",
    // These become files in every future checkout, and a setup script that runs
    // there. Ask before that happens.
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Changing a project's setup",
  },
  {
    name: "settings_set",
    label: "Change Setting",
    description: "Change one Saale setting",
    category: "settings",
    // Changing a setting is consequential. it can widen the agent's own
    // permissions or rewrite the prompt. Ask unless the user opts out.
    defaultPolicy: "ask",
    defaultExposure: "deferred",
    summaryTemplate: "Changing setting {key}",
  },
];

/** Group tools by category key. */
export function getToolsByCategory(categoryKey: string): typeof ALL_TOOL_INFOS {
  return ALL_TOOL_INFOS.filter((t) => t.category === categoryKey);
}

/**
 * Tools no category owns. They are active regardless of the category switches,
 * so the settings UI lists them separately, with their policies and no toggle.
 */
export function getUncategorizedTools(): typeof ALL_TOOL_INFOS {
  return ALL_TOOL_INFOS.filter((t) => t.category === undefined);
}

/** Look up the default policy for a tool by name. */
export function getDefaultPolicy(toolName: string): ToolPolicy {
  return ALL_TOOL_INFOS.find((t) => t.name === toolName)?.defaultPolicy ?? "ask";
}

/**
 * Resolve `{key}` placeholders in a template string against an args object.
 *
 * Unknown or nullish keys are left as `{key}` in the output.
 *
 * @example resolveTemplate("Running {cmd} on {host}", { cmd: "ls", host: "prod" })
 *   → "Running ls on prod"
 */
export function resolveTemplate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key) => {
    const value = args[key];
    if (value === undefined || value === null) return `{${key}}`;
    return typeof value === "string" ? value : String(value);
  });
}

/** Look up a tool's info entry (or `undefined` if not found). */
export function findToolInfo(toolName: string): ToolInfo | undefined {
  return ALL_TOOL_INFOS.find((t) => t.name === toolName);
}

/** Whether a tool's call is something the user is meant to look at. */
export function isAttachmentTool(toolName: string): boolean {
  return findToolInfo(toolName)?.attachment === true;
}

/**
 * The icon a tool wears when nothing describes the call itself: its own, then
 * its category's, then the wrench.
 *
 * Every surface that shows a tool by name reads its icon here, so the compact
 * activity row and the card it expands into never disagree.
 */
export function toolIcon(toolName: string): LucideIcon {
  const info = findToolInfo(toolName);
  return info?.icon ?? getToolCategory(info?.category ?? "")?.icon ?? Wrench;
}

/**
 * Resolve a tool's summary template against its arguments.
 *
 * Replaces `{argName}` placeholders with the corresponding arg value.
 * Returns `null` if the tool has no summary template defined.
 *
 * @example formatToolSummary("web_search", { query: "latest news" })
 *   → 'searching web for "latest news"'
 */
export function formatToolSummary(toolName: string, args: Record<string, unknown>): string | null {
  const info = findToolInfo(toolName);
  if (!info?.summaryTemplate) return null;

  return resolveTemplate(info.summaryTemplate, args);
}

// ─── Tool action description (approval dialog) ────────────────────────────────

/**
 * Friendly labels for tool arguments, per tool.
 * Args not listed here fall back to a humanized key ("dtStart" → "Dt start").
 */
export const TOOL_ARG_LABELS: Record<string, Record<string, string>> = {
  subagent: { role: "Role", task: "Task", background: "In the background" },
  subagent_read: { sessionId: "Subagent" },
  subagent_send: {
    sessionId: "Subagent",
    message: "Message",
    interrupt: "Stop its current turn first",
    background: "In the background",
  },
  read: { path: "File" },
  write: { path: "File", content: "Content" },
  edit: { path: "File", edits: "Edits" },
  bash: { command: "Command" },
  show_file: { filePath: "File", description: "Note" },
  telegram_send: { message: "Message", files: "Files", target: "Group" },
  generate_image: { prompt: "Prompt" },
  edit_image: { images: "Pictures", prompt: "Change" },
  codemode: { code: "Script" },
  chat_respond: { sessionId: "Chat", message: "Message" },
  chat_create: { message: "Message", title: "Title" },
  chat_delete: { sessionId: "Chat" },
  mail_send: {
    to: "To",
    cc: "Cc",
    bcc: "Bcc",
    subject: "Subject",
    body: "Body",
    bodyHtml: "HTML body",
    replyTo: "Reply-to",
    replyToMessageId: "Answers",
    attachments: "Attachments",
    accountId: "Account",
  },
  mail_draft: {
    to: "To",
    cc: "Cc",
    bcc: "Bcc",
    subject: "Subject",
    body: "Body",
    bodyHtml: "HTML body",
    replyTo: "Reply-to",
    replyToMessageId: "Answers",
    attachments: "Attachments",
    accountId: "Account",
  },
  mail_read: { ids: "Emails" },
  mail_headers: { ids: "Emails", names: "Headers" },
  mail_attachment_save: { id: "Email", filenames: "Files" },
  mail_sync: { accountId: "Account", full: "Full refresh" },
  mail_account_update: { accountId: "Account", enabled: "Enabled" },
  mail_list: {
    accountId: "Account",
    folder: "Folder",
    unread: "Unread only",
    starred: "Starred only",
    since: "Since",
    until: "Until",
    limit: "Limit",
    offset: "Offset",
  },
  mail_search: {
    query: "Query",
    accountId: "Account",
    folder: "Folder",
    unread: "Unread only",
    starred: "Starred only",
    tag: "Tag",
    since: "Since",
    until: "Until",
    limit: "Limit",
    offset: "Offset",
  },
  mail_tag: { ids: "Emails", addTags: "Add tags", removeTags: "Remove tags" },
  mail_move: { ids: "Emails", folder: "To folder" },
  mail_folder_create: { accountId: "Account", path: "Folder" },
  mail_folder_rename: { accountId: "Account", from: "Folder", to: "New path" },
  mail_folder_delete: { accountId: "Account", path: "Folder" },
  mail_empty_trash: { accountId: "Account" },
  mail_delete: { ids: "Emails" },
  contacts_list: { limit: "Limit" },
  contacts_search: { query: "Query", limit: "Limit" },
  contacts_create: { name: "Name", email: "Email", company: "Company", notes: "Notes" },
  contacts_update: {
    id: "Contact",
    name: "Name",
    email: "Email",
    company: "Company",
    notes: "Notes",
  },
  contacts_delete: { id: "Contact" },
  calendar_create: {
    calendarId: "Calendar",
    summary: "Title",
    dtStart: "Starts",
    dtEnd: "Ends",
    location: "Location",
    allDay: "All-day",
    timeZone: "Time zone",
    recurrenceRule: "Repeats",
  },
  calendar_update: {
    id: "Event",
    summary: "Title",
    dtStart: "Starts",
    dtEnd: "Ends",
    location: "Location",
    allDay: "All-day",
    timeZone: "Time zone",
  },
  calendar_delete: { id: "Event" },
  task_create: { title: "Title", priority: "Priority", dueDate: "Due", tags: "Tags" },
  task_update: {
    taskId: "Task",
    title: "Title",
    priority: "Priority",
    dueDate: "Due",
    tags: "Tags",
    status: "Status",
  },
  task_delete: { taskId: "Task" },
  job_create: { config: "Definition", modelId: "Model", enabled: "Enabled" },
  job_update: { id: "Job", modelId: "Model", enabled: "Enabled", config: "Definition" },
  job_enable: { id: "Job", enabled: "State" },
  job_run: { id: "Job" },
  job_logs: { id: "Job", limit: "Limit", status: "Status" },
  job_delete: { id: "Job" },
  infra_add_machine: {
    name: "Name",
    host: "Host",
    port: "Port",
    username: "User",
    authMethod: "Auth method",
    password: "Password",
  },
  infra_remove_machine: { id: "Machine" },
  infra_exec: { id: "Machine", command: "Command", timeout: "Timeout", cwd: "Working dir" },
  infra_read_file: { id: "Machine", path: "Path" },
  infra_write_file: { id: "Machine", path: "Path", content: "Content" },
  infra_edit_file: { id: "Machine", path: "Path", edits: "Edits" },
  infra_download_file: { id: "Machine", path: "Path", dest: "Destination" },
  infra_upload_file: { id: "Machine", path: "Path", source: "Source" },
  infra_notes_list: { id: "Machine", category: "Category" },
  infra_notes_get: { id: "Note" },
  infra_notes_upsert: {
    machineId: "Machine",
    title: "Title",
    content: "Content",
    category: "Category",
    id: "Note",
  },
  infra_notes_delete: { id: "Note" },
  web_search: { query: "Query" },
  web_fetch: { url: "URL" },
  memory_search: { query: "Query", collection: "Collection", tags: "Tags", limit: "Limit" },
  memory_create: {
    collection: "Collection",
    title: "Title",
    content: "Content",
    tags: "Tags",
  },
  memory_update: {
    id: "Memory",
    collection: "Collection",
    title: "Title",
    content: "Content",
    tags: "Tags",
  },
  memory_delete: { id: "Memory" },
  settings_list: { key: "Setting" },
  settings_set: { key: "Setting", value: "New value" },
};

export interface ToolActionField {
  key: string;
  /** Friendly label (from TOOL_ARG_LABELS or a humanized key). */
  label: string;
  value: unknown;
}

export interface ToolAction {
  toolName: string;
  /** Friendly tool name, or the raw name for tools outside the catalog. */
  label: string;
  /** One-line "what it does" from the catalog; empty for unknown tools. */
  description: string;
  /**
   * One-line headline of the concrete call ("Send email to a@b. \"Subj\""),
   * or null when it cannot be derived from the arguments alone.
   */
  summary: string | null;
  fields: ToolActionField[];
  /** False for tools outside the catalog (e.g. MCP tools). */
  known: boolean;
}

/** Humanize a camelCase/snake_case key: "dtStart" → "Dt Start". */
export function humanizeKey(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Humanize an ISO date/datetime string.
 *
 * Datetimes at midnight ("date-only" values like due dates) print without a
 * time. Returns null when the value is not an ISO date string.
 */
export function formatDateTimeValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const dateOnly = date.toISOString().slice(11, 19) === "00:00:00";
  const datePart = date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (dateOnly) return datePart;
  return `${datePart}, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** Join a short string list: "a, b" / "a, b and c" / "a, b and 2 more". */
function joinList(values: string[], maxItems = 3): string {
  if (values.length === 0) return "";
  if (values.length <= maxItems) {
    const rest = values.slice(0, -1).join(", ");
    const last = values[values.length - 1];
    return last ? `${rest ? rest + " and " : ""}${last}` : rest;
  }
  return `${values.slice(0, maxItems).join(", ")} and ${values.length - maxItems} more`;
}

type SummaryBuilder = (args: Record<string, unknown>) => string | null;

/** The first line of a block of text, cut to what one summary line can hold. */
function firstLine(headline: string, limit: number): string | null {
  const line = headline.trim().split("\n")[0];
  if (!line) return null;
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}

/**
 * Per-tool one-line summary builders for tools whose arguments alone make the
 * call clear. mostly the tools that sit behind approval by default.
 * Tools with a catalog `summaryTemplate` take precedence over these.
 */
const SUMMARY_BUILDERS: Record<string, SummaryBuilder> = {
  mail_send: (a) => {
    const to = Array.isArray(a.to) ? a.to.filter((v): v is string => typeof v === "string") : [];
    const subject = typeof a.subject === "string" ? a.subject : null;
    if (to.length === 0 && !subject) return null;
    return `Send email${to.length ? ` to ${joinList(to)}` : ""}${subject ? `. \"${subject}\"` : ""}`;
  },
  mail_delete: (a) => {
    const count = Array.isArray(a.ids) ? a.ids.length : 0;
    return count ? `Delete ${count} email${count === 1 ? "" : "s"}` : null;
  },
  mail_tag: (a) => {
    const count = Array.isArray(a.ids) ? a.ids.length : 0;
    return count ? `Tag ${count} email${count === 1 ? "" : "s"}` : null;
  },
  mail_folder_delete: (a) => {
    const path = typeof a.path === "string" ? a.path : null;
    return path ? `Delete folder "${path}" and its mail` : null;
  },
  mail_empty_trash: () => "Empty the trash folder",
  mail_move: (a) => {
    const count = Array.isArray(a.ids) ? a.ids.length : 0;
    if (!count) return null;
    const folder = typeof a.folder === "string" ? a.folder : "";
    return `Move ${count} email${count === 1 ? "" : "s"}${folder ? ` to \"${folder}\"` : ""}`;
  },
  calendar_create: (a) => {
    const title = typeof a.summary === "string" ? a.summary : null;
    if (!title) return null;
    const start = formatDateTimeValue(a.dtStart);
    return `Create event \"${title}\"${start ? `. ${start}` : ""}`;
  },
  calendar_update: (a) => {
    const title = typeof a.summary === "string" ? a.summary : null;
    return title ? `Update event \"${title}\"` : null;
  },
  calendar_delete: () => null, // id-only. resolved server-side (event title)
  task_create: (a) => {
    if (typeof a.title !== "string") return null;
    const due = formatDateTimeValue(a.dueDate);
    return `Create task \"${a.title}\"${due ? ` (due ${due})` : ""}`;
  },
  task_update: (a) => (typeof a.title === "string" ? `Update task \"${a.title}\"` : null), // id-only → server-side
  task_delete: () => null, // id-only. resolved server-side (task title)
  chat_respond: () => null, // id-only. resolved server-side (chat title)
  chat_create: (a) => {
    const short = typeof a.message === "string" ? firstLine(a.message, 60) : null;
    return short ? `Start a new chat: ${short}` : null;
  },
  chat_delete: () => null, // id-only. resolved server-side (chat title)
  read: (a) => (typeof a.path === "string" ? `Read ${a.path}` : null),
  write: (a) => (typeof a.path === "string" ? `Write ${a.path}` : null),
  edit: (a) => (typeof a.path === "string" ? `Edit ${a.path}` : null),
  bash: (a) => {
    const short = typeof a.command === "string" ? firstLine(a.command, 80) : null;
    return short ? `Run: ${short}` : null;
  },
  codemode: (a) => {
    const short = typeof a.code === "string" ? firstLine(a.code, 80) : null;
    return short ? `Run codemode script: ${short}` : null;
  },
  job_run: () => null, // id-only. resolved server-side (job name)
  job_enable: (a) => {
    if (typeof a.enabled !== "boolean") return null;
    return a.enabled ? "Enable a job" : "Disable a job"; // + job name server-side
  },
  job_update: () => null, // id-only. resolved server-side (job name)
  job_delete: () => null, // id-only. resolved server-side (job name)
};

/**
 * One-line headline for a concrete tool call, derived from its arguments.
 *
 * Prefers the catalog `summaryTemplate`, then the per-tool builder, else null
 * (id-only references are enriched server-side. see tool-approval-summary).
 * Client-safe: no database access.
 */
export function summarizeToolAction(
  toolName: string,
  args: Record<string, unknown>,
): string | null {
  const info = findToolInfo(toolName);
  if (info?.summaryTemplate) return resolveTemplate(info.summaryTemplate, args);
  const builder = SUMMARY_BUILDERS[toolName];
  if (builder) return builder(args);
  return null;
}

/**
 * Describe a concrete tool call for the approval dialog:
 * friendly name, one-line summary, and labeled argument fields.
 *
 * Client-safe (no database access). unknown tools (e.g. MCP) still get a
 * labeled breakdown with humanized keys.
 */
export function describeToolAction(toolName: string, args: Record<string, unknown>): ToolAction {
  const info = findToolInfo(toolName);
  const argLabels = TOOL_ARG_LABELS[toolName];

  const fields: ToolActionField[] = Object.entries(args).map(([key, value]) => ({
    key,
    label: argLabels?.[key] ?? humanizeKey(key),
    value,
  }));

  return {
    toolName,
    label: info?.label ?? toolName,
    description: info?.description ?? "",
    summary: summarizeToolAction(toolName, args),
    fields,
    known: info !== undefined,
  };
}
