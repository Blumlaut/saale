---
name: pi-agent-usage
description: Conventions and gotchas for using the Pi agent SDK (@earendil-works/pi-coding-agent) in Saale. Use when creating AI sessions, setting system prompts, calling models, or integrating the Pi agent for any task (email drafts, chat, queue jobs, etc.).
---

# Pi Agent Usage Conventions

Rules and patterns for using `@earendil-works/pi-coding-agent` in Saale.

## Critical: `session.prompt()` vs `agent.prompt()`

**Chat and Telegram: use `session.prompt(text, { images? })` — the same path the Pi TUI uses. Always pass a system-prompt resource loader to `createAgentSession` (see System Prompts).**

`session.prompt()` runs the AgentSession preflight + post-run processing that
`session.agent.prompt()` (the raw core agent loop) bypasses:

- **Pre-prompt compaction check** (catches stale/overflowed contexts)
- **Post-run auto-compaction** at the `agent_end` boundary (real context size
  vs. `contextWindow - reserveTokens`, never mid-run, never aborts the run)
- **Error retry** and **overflow recovery** (compact + `agent.continue()`)
- **`agent_settled`** — the "completely finished" event. `agent_end` only
  means the run iteration stopped; the run may still continue.

Since pi v0.86 the system prompt is derived from the session's **resource
loader** (replayed from the transcript), not from a settable string — the
private `_baseSystemPrompt`/`_systemPromptOverride` fields no longer exist, and
`agent.state.systemPrompt` is read-only. Set the prompt by passing
`resourceLoader: await createSystemPromptLoader(prompt, cwd)` to
`createAgentSession` — do NOT set `session.agent.state.systemPrompt` directly
(it is a derived property the SDK overwrites).

```ts
// ✅ CORRECT for chat/Telegram — TUI-parity prompt path
const { session } = await createAgentSession({
  /* ... */
  resourceLoader: await createSystemPromptLoader(buildAgentSystemPrompt({ ... }), cwd),
});
await session.prompt(userMessage);            // resolves on agent_settled
// or with images:
await session.prompt(userMessage, { images });

// ❌ WRONG for chat/Telegram — bypasses compaction, retry, agent_settled
session.agent.prompt(userMessage);
```

**Never call `session.compact()` from the event tracker or mid-run.**
`AgentSession.compact()` is the MANUAL path: it aborts the in-flight run
first, and firing it more than once (it has no in-flight guard) double-compacts
the session. Compaction is the SDK's job; the session event tracker only
observes `compaction_start`/`compaction_end` and persists the summary.

Use `session.agent.prompt(text, images)` ONLY for short one-shot jobs where
post-run processing is irrelevant:

- Queue jobs: `src/lib/queue/job-handler.ts` (`dispatchAiJob`)
- Email drafts: `src/app/api/email/draft/route.ts`

Chat stream (`src/app/api/chat/sessions/[sessionId]/stream/route.ts`) and the
Telegram processor (`src/lib/telegram/processor.ts`) use `session.prompt()`.

## System Prompts

**Always set a custom system prompt.** Never rely on the default Pi base prompt (it contains coding-agent noise irrelevant to end users).

Provide it via a resource loader at session creation — this is the only
mechanism that survives the SDK's per-turn prompt resolution (see Critical
section above):

```ts
import { buildAgentSystemPrompt, createSystemPromptLoader } from "@/lib/pi/processing-state";

const { session } = await createAgentSession({
  /* ... */
  resourceLoader: await createSystemPromptLoader(
    buildAgentSystemPrompt({ customInstructions, toolConfig }),
    cwd, // session dir for chat sessions, process.cwd() for one-shot jobs
  ),
});

// ... later ...
await session.prompt(userMessage);
```

`createSystemPromptLoader(prompt, cwd)` (from `src/lib/pi/processing-state.ts`)
wraps `DefaultResourceLoader` with no workspace, so it discovers nothing (no
extensions, skills or context files) — Saale builds its own prompts and runs
headless. It calls `await loader.reload()` because `createAgentSession` does
NOT reload a caller-provided loader.

### Project instructions and skills (`workspace`)

`createAgentResourceLoader` takes `workspace: { cwd, root }`
(`sessionWorkspace(userId, cwd)` in `src/lib/pi/project-context.ts`), which
`createPersistentSession` always passes: a coder chat names its worktree, every
other chat the workspace root. Pi then discovers:

- **`AGENTS.md`** (`AGENTS.override.md`, `CLAUDE.md` fallbacks) through its own
  `loadProjectContextFiles`, with the workspace root standing in for the agent
  dir, so the user's own root file applies and a project's checkout applies
  after it.
- **`.pi/skills`** through `additionalSkillPaths`, so `SKILL.md` discovery,
  frontmatter and the prompt section stay Pi's.

Two filters keep it to the tenant: `agentsFilesOverride` drops files above the
workspace root (Pi walks to `/`), and `skillsOverride` drops skills outside it
(Pi's `loadSkills` also reads the host's `~/.agents/skills`). Both are the
backstop for the isolation rule — never remove them, and never let a new
discovery path reach the loader unfiltered.

Without a `workspace`, `noContextFiles`/`noSkills` stay on, which is what the
one-shot jobs get. Discovery runs at session creation, like the TUI: editing
`AGENTS.md` mid-run does not re-read it.

`buildAgentSystemPrompt()` builds the Saale assistant prompt from the user's
custom instructions + tool config.
One-shot jobs (email drafts, queue jobs) that set a bespoke prompt should use
`createSystemPromptLoader(bespokePrompt, cwd)` as well.

The final prompt the model sees is the custom prompt as the `preamble`, then Pi's
own sections: `<model>` names the model the request goes to, `<cwd>` the working
directory, and `codemode`/`mcp_servers` follow when those tools are on. Pi's
default `tools`, `rules` and `docs` sections only fill a prompt with no
`preamble`.

### The prompt never changes mid-session

Providers cache on an exact byte prefix and the system prompt is its head, so a
prompt that changes between two turns makes the provider process the whole
conversation again. Pi rebuilds the prompt on every request, so
`createPromptStabilityExtension` (`src/lib/pi/prompt-stability.ts`) holds it
still: the session waits for the tool namespaces that are still connecting
before its first prompt, and every later prompt repeats the sections of that
first one. It must stay the last entry in `createAgentResourceLoader`'s
extension factories, after the one that writes `codemode` and the MCP servers.

A section describes the session as it was at its first prompt, and anything it
reports about live state (a server's connection, a clock) stays frozen there.
Where a change is genuinely needed, rebuild the session on the next message as
`syncPooledAgentSession` does.

### Prompt conventions by feature

| Feature     | Prompt style                                                         | Reference                                               |
| ----------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| Chat        | `buildAgentSystemPrompt()` (assistant + custom instructions + tools) | `src/app/api/chat/sessions/[sessionId]/stream/route.ts` |
| Coder chat  | `buildCoderSystemPrompt()` (coding identity + git rules + tools)     | `src/lib/pi/coder-prompt.ts`                            |
| Email draft | Task-specific, output-only rules                                     | `src/app/api/email/draft/route.ts`                      |
| Queue jobs  | JSON-only, structured output                                         | `src/lib/queue/job-handler.ts`                          |

## Model Runtime

**Always use `buildModelRuntime(userId)` from `src/lib/pi/models`** (or
`buildGlobalModelRuntime()` for the admin's global configuration). This creates a
`ModelRuntime` whose providers, models and credentials are all Pi's — Saale adds
none of its own except the OpenAI-compatible endpoint.

```ts
import { buildModelRuntime } from "@/lib/pi/models";

const { modelRuntime, models } = await buildModelRuntime(userId);
```

**Never call `ModelRuntime.create()` bare.** Its defaults read the _host's_
`~/.pi/agent/auth.json`, `models.json` and `models-store.json` (SDK docs,
"Credential priority"), so a server running on a machine where the operator uses
Pi would hand every tenant that operator's provider keys, private endpoints and
catalog cache. `buildModelRuntime` passes Saale's own stores:

```ts
{
  credentials: createProviderCredentialStore(scope),  // src/lib/providers/credential-store.ts
  modelsPath: null,
  modelsStore: createModelsStore(),                   // src/lib/providers/models-store.ts (Redis)
  allowModelNetwork: false,
}
```

Keep it that way. (Environment-provided keys — `ANTHROPIC_API_KEY` etc. — are
still honoured by the SDK, so keep provider keys out of the app's environment
too.)

**Dispose a runtime you built yourself.** A `ModelRuntime` keeps catalog
refreshes and auth resolution running in the background. The pooled session owns
its chat's runtime and `agent-pool.ts` disposes it when the session is evicted;
a one-shot run (`src/lib/providers/login.ts` in a `finally`, email drafts, queue
jobs, watcher ticks) disposes its own when it ends. `await modelRuntime.dispose()` stops
catalog refreshes and auth resolution and waits for in-flight credential writes.
`disposeModelRuntime()` (`src/lib/pi/dispose-model-runtime.ts`) is the shared
call, and it logs a failed dispose so teardown continues.

Pi labels its own requests: an OpenRouter app title and referer, an NVIDIA
billing origin, an OpenCode client. `createRequestHeadersExtension()`
(`src/lib/pi/request-headers-extension.ts`, added in `baseExtensionFactories()`)
drops those headers, so every request a Saale session makes goes out
unattributed. It has to stay in the loader of every session, one-shot jobs
included.

### Providers, credentials and models are Pi's

**Never add a provider, a model or an auth field to Saale.** Pi's runtime already
knows every provider it can talk to, how each authenticates, and which models it
serves; the settings UI lists `modelRuntime.getProviders()`
(`src/lib/providers/catalog.ts`) and signs in through Pi's own flows
(`src/lib/providers/login.ts`). A provider Pi gains appears in Saale with no
change here.

- **Credentials** live in `provider_api_key.encryptedCredential`, one encrypted
  Pi `Credential` (`{ type: "api_key", key, env }` or an OAuth token set) per
  provider per scope. `encryptedKey` is the OpenAI-compatible endpoint's key
  only. A user reads their own credential and inherits the global one.
- **Sign-in** runs Pi's `login(providerId, authType, interaction)` detached, with
  the interaction transported over Redis so a browser can answer it. Browser-OAuth
  flows bind a loopback callback on the _server_, which the user's browser cannot
  reach — Pi's flows all offer a headless path (device code, copy code, or pasting
  the final redirect URL), and its own instructions tell the user which. A select
  prompt's `default` (the option an app may pick without asking) crosses as
  `defaultOption`, and `provider-login-sheet.tsx` offers that option first as the
  step's primary button. The sign-in builds its own runtime and disposes it once
  the flow settles.
- **Model lists** come from Pi's catalog, plus the overlay Pi fetches from
  `pi.dev` (cached in Redis, refreshed detached; `PI_OFFLINE` disables it —
  Pi itself only consults that variable on `create()`).
- **The one exception** is `custom`: an OpenAI-compatible endpoint Pi does not
  know, registered with `registerProvider` (its key via `setRuntimeApiKey`) and
  described by Saale's own limits and capability map. `definesProviderModels()`
  in `src/lib/providers/config.ts` is true for it alone.

### Resolving a specific model

**Use `modelRuntime.getModel(provider, modelName)`.** The returned definition is
the one to pass to `createAgentSession` — do not copy or adjust it:

```ts
const { modelRuntime, models } = await buildModelRuntime(userId);
const model = modelRuntime.getModel(provider, modelName);
```

**Never raise `model.maxTokens`.** pi-ai's `buildBaseOptions` sends the model's
`maxTokens` as the request's `max_tokens` (clamped to `contextWindow`), so it
must describe the real endpoint. Raising it to the context window makes
providers reject the whole request — DeepSeek answers
`400 Invalid max_tokens value, the valid range of max_tokens is [1, 393216]`,
Anthropic and Mistral cap output well below their context windows too. When a
request fails this way `stopReason` is `"error"` with empty content, which looks
like a silent no-op rather than an error.

For the OpenAI-compatible endpoint (the one provider Pi's catalog can't
describe), the limits come from the user's provider config (`contextWindow` /
`maxOutputTokens` on `provider_api_key`, applied via `limitFields()` in
`src/lib/providers/limits.ts`). Never invent those numbers in code.

### Available models (for UI lists)

`buildModelRuntime()` returns a `models` array already filtered by admin config. Use this for dropdowns and selectors.

## Session Creation

### Chat sessions

`src/lib/pi/chat-session-factory.ts` is the one place a chat's agent session is
built — the stream route and `/compact` both call it, so they cannot drift:

```ts
export async function createChatAgentSession(options: {
  userId: string;
  sessionId: string; // ChatSession.id
  chatSession: ChatSessionModelConfig; // model, thinking level, tool config
  model?: { provider: string; name: string }; // omitted → user's default chat model
  customInstructions: string | null;
  toolPolicies: Record<string, string> | null | undefined;
  /** Where an approval card goes (see Approvals below). */
  emitApprovalRequest: (request: ApprovalRequest) => void;
}): Promise<{ session: AgentSession; sessionDir: string }>;
```

No session wraps its own tools. `createAgentResourceLoader()` adds
`createToolApprovalExtension()` (`src/lib/pi/tool-approval-extension.ts`) to
every interactive session, and Pi runs its `tool_call` handler for every call
whichever way the tool was registered: Saale's own, a plugin's, an MCP server's,
and the nested calls a codemode script makes. Pass `toolPolicies`,
`mcpServerPolicies` and `emitApprovalRequest` down to it from the place that
builds the session.

A tool whose policy is `off` is left out of the tool list as well as blocked, in
`resolveTools()` — an unbuildable tool is not declared to the model. The gate
still answers `off` for the tools that appear after the session exists.

For web chat, build the emitter with `createChatApprovalEmitter(sessionId)`
(publishes on the session event bus); Telegram has its own (a card in the chat).

### Starting a session's extensions

`createAgentSession` does **not** emit `session_start`. Pi emits it from
`session.bindExtensions()`, and that is where extensions connect and register
their tools — so a session that is never bound has no MCP servers and no
`codemode` tool (registered inactive). Call `startSessionExtensions(session)`
(`src/lib/pi/processing-state.ts`) once after creating any session whose loader
includes extensions: it binds, then activates `codemode`.

### Codemode (on by default)

Saale runs Pi's `codemode` tool in every session that can call tools. The model
writes a short JavaScript script that calls tools through `ctx.executeTool()`,
which means **nested calls still go through Saale's approval gate** — they are
`tool_call` events like any other, tagged with the id of the call that started
the script.

- One tool per category is listed in the catalog the model reads: its list tool
  when it has one. The catalog is the model's map of what exists, not a
  reference. setters, updaters and the narrower reads behind a list are
  reachable but unlisted, found with `api()` (`ToolInfo.defaultExposure`,
  enforced by `__tests__/lib/pi/tool-catalog-drift.test.ts`).
- Pi writes the catalog into the `codemode` section of the system prompt: the
  tool names with their declarations, and one line per namespace. It builds that
  from `getAllTools()` and each tool's exposure. Its `codemode` tool description
  is fixed, so nothing in Saale restates the catalog. `CODEMODE_INLINE_BUDGET`
  (`tool-categories.ts`) is the declaration budget; a tool past it is still
  named, and `api("<name>")` shows its parameters.

- The extension comes from `createAgentResourceLoader()`; the tool is registered
  inactive and `startSessionExtensions()` activates it.
- Do **not** activate it through `defaultTools` in `createSessionSettings()`:
  Saale passes `noTools: "builtin"`, which makes Pi ignore `defaultTools`, and
  naming Pi's built-in tools would activate the _host's_ file/shell tools when
  Open Terminal is not configured.
- `noTools: "builtin"` still activates extension-registered tools that Saale
  supplies through `customTools` — that is how `read`/`bash`/`edit`/`write` and
  the Saale tool categories remain active.

#### The script is the approval unit

`codemode` is registered by its extension at `session_start`, after the session
is built. The `tool_call` gate sees it the same as everything else, so the
script and the calls inside it are decided in one place.

A script's calls each carry their own policy, so gating them one by one puts a
card in front of the user per call — the same decision, asked N times. Instead
the script is the approval unit: one card **listing the calls that would ask on
their own**, and one click that stands in for all of them.

- **What a card covers** is read from the script source
  (`readScriptToolReferences`, `src/lib/pi/codemode-script.ts`; shared with the
  transcript card) and resolved against the registry (`pi.getAllTools()` plus
  `pi.getActiveTools()`, Pi's own callable rule — `codemode` itself is
  `model-only`, so a script can never start a script).
- **Only `ask` tools are covered.** A command-aware `auto` tool (`bash`,
  `infra_exec`) keeps its per-call gate: its decision is made from the command,
  which only exists at the call, where a card can show it. A tool the script
  reaches by a computed name is covered by nothing and asks for itself — the
  card says so (`dynamic`). A script that only searches the catalog names no
  tools, so it costs no card either.
- **The grant** is recorded by `grantApprovalScope()`
  (`src/lib/pi/approval-scope.ts`) against the call the user approved, and the
  gate consults `isApprovalScopeGranted()` before asking about a nested call
  (`<parent>/<n>`). It is process-local (the nested calls run where the wait
  settled), released when the script's result arrives, and expires with the
  approval window. Anything that decides a call outside the gate has to consult
  it too, or a covered call asks again.
- **The policy for `codemode` itself** decides whether a script asks at all:
  `off` blocks scripts outright (nothing else can — no other gate sees them),
  `ask` always asks, and `auto` (the default) asks only when a script reaches a
  tool that would ask. `allow` runs the script as one step and leaves every call
  to its own policy. The gate resolves every policy through `resolveToolPolicy()`
  (`src/lib/pi/tool-policy.ts`).
- `codemode` is in the tool catalog with no category (it is active whatever the
  category switches say), so the settings UI lists it in its own "Always active"
  group.

## MCP servers (per user)

`src/lib/mcp/` holds the whole feature: `shared.ts` (client-safe rules),
`servers.ts` (DB → Pi config), `probe.ts` (connection test).

- **Config lives in the database, not `mcp.json`.** `createUserMcpExtension(userId)`
  loads the user's enabled servers and passes them to `createMcpExtension({
loadConfig })`. Never let the MCP extension read the host's Pi directory: it
  belongs to whoever installed Pi on the machine.
- **Nothing runs on the app host.** An HTTP server gets a URL and an optional
  bearer token (or an OAuth sign-in). A stdio server gets a command line, and
  `createUserMcpTransport` runs it through `sandbox-exec` in the owner's
  workspace container (`src/lib/mcp/stdio.ts`), never with `spawn`: a command Pi
  started itself would carry the app's environment and privileges. A shared
  (instance-owned) server is always HTTP, because a command would have to run in
  one account's workspace.
- **Exposure is always `codemode`.** MCP tools stay out of the model's tool
  declarations and are reached from codemode scripts, which Saale enables
  anyway — a server with hundreds of tools does not bloat every prompt.
- **MCP tools are gated by the session's own gate.** They are registered _after_
  the session is built, which is what the `tool_call` extension covers.
  `createUserMcpExtension()` returns the server policies with the extension, and
  `createAgentResourceLoader()` hands them to `createToolApprovalExtension()`:
  the user's per-tool policy, then the server's, then `ask`.
- **A config change must evict the user's pooled chats** (`evictUserSessions`)
  — a pooled session's extensions are fixed at creation.
- **No server-to-client stream** (`createTransport` → `openGetStream: false`).
  Pi opens a long-lived GET stream per server by default, but a pooled session
  is evicted with `session.dispose()`, which does _not_ emit `session_shutdown`
  — the MCP extension only closes its connections there. With the default
  transport every evicted session would leak one open stream per server for the
  life of the process. The trade-off: a server whose tool list changes is
  re-read on the next connect, not mid-session.
- **OAuth is per user, and the host's sign-ins must stay out of reach.**
  `lib/mcp/oauth.ts` authenticates a token-less server with Pi's
  `McpOAuthProvider`/`authorizeMcp`, against Saale's own encrypted
  `McpOAuthCredential` store and Saale's public redirect URI
  (`<BETTER_AUTH_URL>/api/mcp/oauth/callback`) — never the default provider,
  whose credentials live in `<agent directory>/mcp-auth.json`, a _host-wide_ file
  shared by the operator's Pi CLI and every tenant. The agent session only sends
  and refreshes the stored token (a Redis lock serialises refreshes, since they
  rotate); when it cannot, it throws `McpOAuthAuthorizationRequiredError`, which
  the extension reports as `needs-auth`. The browser sign-in itself runs from the
  settings page (`/oauth/start` → the callback), because a session cannot open
  one.
- **Interactive sessions only.** `createAgentResourceLoader` connects MCP for
  web chat and Telegram, which can both present an approval card. Unattended
  runs (an automation firing, a watcher script) pass no `interactive` context:
  they have no approval channel, so an `ask` server could only block, and running
  third-party tools unattended is not a decision this code makes for the user.
  (The same context gates `codemode`, for the same reason.)

```ts
const resourceLoader = await createAgentResourceLoader({
  prompt,
  cwd: sessionDir,
  interactive: { userId, sessionId, toolPolicies, emitApprovalRequest },
});
const { session } = await createAgentSession({ /* … */ resourceLoader });
await startSessionExtensions(session);
```

#### Changing a chat's settings

A pooled session's model, thinking level and tool loadout are fixed when it is
built. `PATCH /api/chat/sessions/:id` therefore also updates the live session
(`syncPooledAgentSession`): `session.setModel()` / `session.setThinkingLevel()`
for models and levels, and a pool eviction when the tool loadout changes (tools
are resolved from the config at creation). Writing only to the database leaves
the chat answering with the previous model until the session is evicted.

### Without tools (simple text generation like email drafts)

```ts
const { modelRuntime } = await buildModelRuntime(userId);

const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime,
  settingsManager: createSessionSettings(), // never the host's ~/.pi/agent settings
  noTools: "all", // disable everything
  model,
  customTools: [],
  resourceLoader: await createSystemPromptLoader(bespokePrompt, process.cwd()),
  thinkingLevel: "off", // one-shot jobs want a deterministic, cheap level
});
```

Use `noTools: "all"` when you don't need any tools. This is lighter than `noTools: "builtin"`.

## Thinking Levels

The SDK supports these thinking levels: `off`, `minimal`, `low`, `medium`,
`high`, `xhigh`, `max`. Not all models support all levels — the SDK clamps to
what the model supports.

**`src/lib/pi/thinking-levels.ts` is the single source of truth** for the level
list and for resolving a stored setting. `"default"` is Saale's extra setting:
it means "no opinion", and it must resolve to _no_ option so Pi keeps its own
level (the level recorded in the session file, the user's Pi setting, or Pi's
built-in default).

```ts
import { thinkingLevelOption } from "@/lib/pi/thinking-levels";

await createAgentSession({
  /* ... */
  ...thinkingLevelOption(session.thinkingLevel), // omitted for "default"
});
```

Passing a level explicitly always overrides Pi — that includes `"off"`, which is
why `"off"` and `"default"` are different settings. Never write
`thinkingLevel: value || "off"`: it silently converts "no opinion" into an
override.

Store settings with `normalizeThinkingLevelSetting()`; `/api/models/thinking-levels`
reports the levels a specific model supports for UI filtering.

## Streaming Responses

For SSE streaming (chat, email drafts), subscribe to the session and forward events:

```ts
const unsubscribe = session.subscribe((event) => {
  switch (event.type) {
    case "message_update":
      // Forward cumulative text as `token` events
      break;
    case "agent_settled":
      // Run completely finished (after any compaction/retry) — emit `done`,
      // close stream. NOT agent_end: that only stops one run iteration and
      // the SDK may continue (auto-compaction, overflow retry).
      break;
  }
});
```

### Non-streaming (one-shot, queue jobs)

Use a Promise + subscribe pattern with timeout:

```ts
return new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    unsubscribe();
    reject(new Error("AI task timed out (5min)"));
  }, 5 * 60_000);

  const unsubscribe = session.subscribe((event) => {
    if (event.type === "agent_end") {
      clearTimeout(timer);
      unsubscribe();
      // Extract text from last assistant message
      resolve(text);
    }
  });

  session.agent.prompt(prompt);
});
```

Reference: `src/lib/queue/job-handler.ts` (`dispatchAiJob`)

## Chat Send Queue

Messages submitted while a generation runs are queued instead of rejected
(`ChatMessage.queuedAt`): they stay out of the conversation and render in the
composer's queue strip (`src/components/chat/queued-messages.tsx`).

- **Delivery** — the stream route drains the queue (`src/lib/chat/drain-queue.ts`):
  at run settle it claims the oldest queued message and prompts it as its own run
  (`session.prompt()`, re-wiring persistence), then repeats. It runs server-side,
  so queued messages are answered even when every client has navigated away.
- **Send now** — `POST /queue/:messageId` steers the message into the running
  agent (`session.steer`) when the session is streaming in this process; otherwise
  the message stays queued (409) and the drain delivers it in order.
- **One tracker per run** — `wireSessionPersistence()` replaces the previous
  run's tracker, and a new run must `await waitForPersistenceTeardown(sessionId)`
  first. Wiring mid-teardown leaves the run unpersisted and double-publishes
  every stream event.
- **Transcript queries must exclude queued rows** (`queuedAt: null`) — the
  conversation, shared chats, title generation and memory extraction all do.

## Restart Recovery

A chat's agent lives in the web process, so a restart (deploy, crash, reboot)
ends every run in flight. The `ChatRun` row is how a restart finds them
(`src/lib/chat/run-record.ts`):

- **A row means a run nobody settled.** It is written when a run claims its
  message and deleted when the run is over, after the run's DB saves have landed
  (`agent_settled` in `session-event-tracker.ts`). Deleting it earlier turns a
  finished run into an unanswered message.
- **Its `heartbeatAt` says whether anyone is still working on it.** The tracker
  refreshes it with the run's liveness every `ACTIVE_SESSION_HEARTBEAT_MS`,
  whatever Pi is streaming; `RUN_HEARTBEAT_STALE_MS` is the window. A resume that
  is still building its agent keeps refreshing it (`startClaimHeartbeat`), or
  another process takes the claim for a dead one.
- **Claiming rewrites the heartbeat and the row stays.** The update matches the
  value that was read, so one of two processes booting together wins, and a resume
  that dies before it settles is still the run a later pass resumes.
  `dropInterruptedChatRun` removes a record that will never be resumed (answered,
  stopped, overtaken by a newer message), matched on the whole row so it can never
  take a new run's record.

Two paths resume a run, and both go through `prepareChatRun({ resume: true })`:

1. **The user's reconnect.** `decideStreamAction` resumes from the record before
   any guess based on the messages, which is what makes a run that already saved a
   turn of its own resumable at all: the conversation ends on the model's turn, so
   every message-based check reads the chat as idle.
2. **The sweep** (`resume-interrupted-runs.ts`), a minute after boot and every
   minute after, for chats nobody came back to and for resumes that died too.

Resuming continues the turn the transcript still holds (`interrupted-turn.ts`),
so the model reads what it already did instead of starting over:

- **An orphaned tool call is answered, not dropped.** The assistant message with
  its call is in the transcript already (persisted at `message_end`, before the
  tool runs), and a request that answers a call with a user message is rejected by
  every provider. The call gets a result saying the instance stopped, so the model
  checks the state before repeating a command that may already have landed. The
  same repair runs on the plain prompt path, since any prompt appends after the
  branch's last entry.
- **A finished turn with no calls is abandoned** (`rewindLeafBefore`) and the
  message asked again: a new message may not follow an assistant turn.
- **The run itself is a `sendCustomMessage` with `triggerTurn: true`**, so Pi runs
  it as a normal turn with compaction, retries and `agent_settled`. The note is
  context (`display: false`), and the answer lands as new assistant rows.
- **Only a transcript in place is continued.** A prompt that was edited since, or
  one a later message overtook, falls back to prompting the message.

`hasFinalAnswer` (`src/lib/chat/run-answer.ts`) is the backstop: a record whose
message already has a reply without tool calls is a leftover, and resuming it
would answer the message twice.

## Message Editing (History Rewind)

`PATCH /messages/:messageId` rewrites the DB history: the message is updated in
place and everything after it is deleted. The Pi transcript is **append-only**,
so the DB write alone is not enough — a plain re-prompt appends the edited text
after the messages the edit deleted, and the model reads the edit as a brand new
message following the old conversation.

- The edit route leaves a rewind request in Redis
  (`setPendingHistoryRewind`) with the pre-edit content and the message's index
  among the session's saved user messages.
- The stream connection that prompts the edited message applies it first
  (`applyPendingHistoryRewind`) — `session.navigateTree()` on the message's
  transcript entry, Pi's own "edit an earlier message" primitive. It moves the
  leaf to the entry's parent, so the prompt replaces the message. The
  abandoned branch stays in the JSONL but drops off the active path. Since pi
  v0.87 the `SessionManager` is canonical for the provider context (every
  request is rebuilt from its projection), so moving the leaf is the whole
  rewind — `navigateTree()` resyncs the agent's public state itself. The root
  case (edited first message, no parent entry) uses
  `sessionManager.resetLeaf()` + `session.refreshContext()` instead.
- Read-then-claim the request: a rewind belongs to one specific message, and
  consuming it while prompting an unrelated one throws the edit away.
- An edit releases the send queue's stop hold (`releaseSendQueue`), like sending
  does. Stop holds the queue, and the stream route refuses to prompt anything
  while it is held, so without this an edit after Stop is saved and never
  answered: the transcript keeps the original message and the next prompt sends
  that instead of the edit.
- Never guess which entry to rewind to — a wrong pick deletes history. Match on
  the DB position, verified against the pre-edit content, then fall back to the
  closest content match; skip the rewind when nothing matches.
- Rewinding past a compaction entry drops the summary from the active path (the
  entries it summarized are still there) — editing pre-compaction history means
  reverting to pre-compaction context, the same as Pi's TUI.

## Tool Construction (`defineStructuredTool`)

Every Saale tool is built with `defineStructuredTool`
(`src/lib/pi/tools/tool-result.ts`), never Pi's `defineTool`: one object
produces both forms of a result, so the model's text and the programmatic result
cannot drift.

- `text` — what the model reads: the existing prose, or
  `JSON.stringify(payload, null, 2)`.
- `structuredContent` — what a codemode script or a watcher tick receives.
- `meta` — UI metadata (the `_saale*Meta` block: file cards, links, approvals).
  Never inside the value, which is what a script reads.

`outputSchema` is not optional. Pi hands `structuredContent` to a script only
for tools that declare one; without it the script gets the model's text instead
— text that carries UI metadata and an echo of the call's own arguments, which
is how a script ends up matching a marker against its own query.
`__tests__/lib/pi/tool-results.test.ts` fails CI when a tool skips it.

A new tool needs no registry entry: `ALL_TOOL_INFOS`, `TOOL_CATEGORIES` and the
codemode exposure derive it. A new _category_ or _purpose_ is likewise derived.

`directCallError` is attached in `resolveTools()` (`src/lib/pi/tool-registry.ts`),
so a model that calls a tool the chat left out gets a sentence saying why, where
Pi would answer `Tool <name> not found`. A tool whose policy is `off` is reported
as the user's setting, and any other left-out catalog tool as not enabled for
the chat. Pi's codemode tool answers for the codemode and deferred tools, and the
shared answer leaves those alone.

## Subagents

`subagent` (`src/lib/pi/tools/subagent-tools.ts`) hands a task to a new child
chat and takes its report, `subagent_send` sends a follow-up to a child this
chat already started, and `subagent_read` lists the children or reads one. A
child is a `ChatSession` with `parentSessionId` set, not a Pi session in the
parent's process: it has its own pool entry, transcript, approval cards and
JSONL, and the user can open it, watch it and continue it.

- **The child runs through `respondInChat`.** That is the same server-side run
  a message in that chat starts, which is what makes a child work with no client
  attached and stream to whoever opens it.
- **The role decides the tool set and the policies.** `scout` reads and runs
  reads only; `worker` gets the coder set. A child never inherits its parent's
  `resolveCoderToolPolicies`, so a role states `write`/`edit` itself, and a
  role's `off` is final: a stored `allow` cannot reopen it. A role's `toolConfig`
  never opens `subagent`, so a chain is one level.
- **`readOnlyShell` is what keeps a reader's shell honest.** A command the
  classifier reads as a read runs; anything else is put to the user even when
  the chat's policy for `bash` is `allow` (`tool-approval-extension.ts`).
- **A child works in its parent's checkout.** `ensureChatAgent` passes the
  parent's id to `ensureWorktree`, so a child never provisions a worktree, and
  `checkoutOwnerId` (`src/lib/coder/checkout.ts`) is the read side of the same
  rule for the panel, the terminal and every git action. Removing a child leaves
  that checkout where it is: it has no `CoderWorktree` row of its own, so
  `deleteChatSession` stops the commands carrying the child's id and nothing
  else. The child's row menu removes one, the parent's removes them all through
  `requestSubagentDelete`.
- **Every child has a name**, and the call hands it to the model: `subagentNameFor`
  (`src/lib/chat/subagent-names.ts`) turns the child's id into `adjective +
creature` ("Brisk Otter"), so it needs no column and a child from before the
  name existed has one too. The name is in the output schema, the card's meta,
  `SubagentSummary` and the report, which is how a chat refers to an agent it is
  no longer waiting on.
- **`background: true` returns at once** and the report is posted into the
  parent with `respondInChat` when the child settles (`subagent-report.ts`),
  retrying while the parent is busy. Both the prompt and the tool tell the model
  to end its turn after a background dispatch: the report is a message that
  cannot be delivered into a chat still holding the turn, which is what a model
  that sleeps or polls for the child produces.
- **Progress reaches the card through `onUpdate`**, built with `toToolResult`
  so a partial result and a final one carry the same `_saaleSubagentMeta` block.
- **A child's approval card lands in the chat that started it.** The request
  carries `parentSessionId` (`requestToolApproval`), `createChatApprovalEmitter`
  publishes it on both session buses, and `pendingSubagentApprovals` puts a
  child's open requests in the parent's `approvals_snapshot` so a reload cannot
  drop the card the run is blocked on. `ApprovalPayload.sessionId` is what the
  client answers over, and `recordDecisionAndNotify` clears the parent's copy.
  `/stfu` in the parent accepts and covers its children's calls: a subagent
  inherits the mode from the chat that handed it the work.
- **A call that is cut off still reports.** The blocking path races the child's
  run against the call's abort signal, which a codemode script's deadline fires
  (`finish()` aborts every pending call). When the child outlives the call, its
  report goes into the parent with `deliverSubagentReport`, the same path a
  background child takes: the work was done either way.
- **`subagent_send` continues a child and keeps its transcript.** The lookup
  requires `parentSessionId` to be the caller, so a chat can only reach its own
  children. A busy child refuses the message unless `interrupt: true`, which
  records the running turn as stopped on purpose and calls `stopChatGeneration`
  first; the prompt then retries while the aborted turn releases its pool claim.
  `respondInChat` refuses a subagent chat unless the caller passes
  `allowSubagent: true`, which only the subagent tools do.
- **Both run tools share one driver** (`runChildTurn`, `childResult`,
  `reportLater`): progress card, background return, the cut-off report and the
  busy translation are the same for a launch and a follow-up.
- **`subagent_read` reads a child later.** It lists this chat's children with
  the answer each last gave (`readSubagents` in `src/lib/chat/subagents.ts`), so
  a model whose call never returned finds the child again by name. A child
  cannot call it, since a role never opens its own category.
- **A working child is not a stall.** `ensureChatAgent` passes `keepWaiting:
hasWorkingSubagent` to the idle timeout, so ten minutes without a session
  event while a child works re-arms the window instead of aborting the parent.
- **A child stays out of the top-level chat list, phone notifications and memory
  extraction.** A new per-chat scan of `ChatSession` needs the same
  `parentSessionId: null` / skip.
- **Starting a child broadcasts `broadcastChatsChanged()`**, which is the one
  signal every chat list reads itself on (see "Chat lists" below). Without it the
  sidebar keeps showing the count it last read.
- **The `subagent` category belongs to the `subagents` feature**, so an admin
  switch removes the tool from `resolveTools`, the line from the prompt (the
  factory gates the config with `gateToolConfig`) and every surface that offers
  it: the chat settings row, the sidebar fold and the panel's Agents tab, which
  all read `useFeature("subagents")`.

## Chat lists

Every list of chats (the sidebar, its phone sheet, the coder board and the coder
panel's list) reads the same rows and subscribes through one hook,
`useChatsChanged` (`src/hooks/use-chats-changed.ts`).

- **One signal, not one per fact.** A row carries a title, a pin, a watcher mark,
  a delete in flight and a child count. Each of those used to have its own event,
  listener and broadcast, and a feature that forgot one left the lists showing a
  row that had moved on. Now any write that touches a chat row calls
  `broadcastChatsChanged()` (`src/lib/chat/session-events.ts`) and every list
  reads the sessions again.
- **The poll is the backstop.** The hook re-reads on focus and every
  `CHATS_POLL_MS` while the tab is visible, so a change no client can see (a
  watcher fire, another device, a background child's report) lands anyway.
- **A new fact on a row needs nothing here.** Add the field to the sessions
  endpoint and read it; the list already refetches on everything that writes it.
- **Aggressive polling is separate.** `useDeletingPoll` (2s) is for a row the
  server is visibly removing, not for discovering changes.

## Anti-Patterns

| Anti-pattern                                                                       | Why                                                                                                                                                                                                                                                       | Fix                                                                                                                                         |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardcoding a provider list, a base URL, or a model catalog                         | Pi's runtime already knows every provider, how it authenticates and which models it serves; a hand-kept list drifts, and `registerProvider` _replaces_ a provider's model list, dropping the metadata Pi had (`thinkingLevelMap`, `compat`, input limits) | Read `modelRuntime.getProviders()`; authenticate through Pi's own `login()` flows (`src/lib/providers/login.ts`)                            |
| Storing a provider's API key in a field Saale invents                              | Pi's credential is not always one key — Cloudflare needs an account and gateway id, Bedrock and Azure resolve ambient config, OAuth stores tokens that Pi refreshes                                                                                       | Let Pi produce the credential and store it whole (`encryptedCredential`, one encrypted `Credential` per provider)                           |
| `session.agent.prompt()` for chat/Telegram                                         | Bypasses SDK compaction, retry, `agent_settled` — treats a stopped run as finished                                                                                                                                                                        | Use `session.prompt()` (with a system-prompt resource loader)                                                                               |
| Re-prompting an edited message without rewinding the transcript                    | The append-only transcript still holds the deleted history, so the model reads the edit as a new message                                                                                                                                                  | Rewind first — see "Message Editing (History Rewind)"                                                                                       |
| Re-prompting a message a restart interrupted                                       | Its turn is already in the transcript: the model reads the request twice, and an orphaned tool call makes the request one every provider rejects                                                                                                          | `prepareChatRun({ resume: true })`. see "Restart Recovery"                                                                                  |
| Deleting the `ChatRun` row before the run's saves land                             | A restart in that window resumes a run whose answer is already written                                                                                                                                                                                    | `endChatRun` after `Promise.allSettled(pendingSaves)`                                                                                       |
| Calling `session.compact()` on token thresholds / mid-run                          | Aborts the in-flight run; no in-flight guard → double compaction                                                                                                                                                                                          | Let the SDK auto-compact at run boundaries; only observe `compaction_*` events                                                              |
| Treating `agent_end` as "done"                                                     | Run may continue after compaction/error retry                                                                                                                                                                                                             | Emit `done` on `agent_settled`                                                                                                              |
| `getAvailable()[0]` for model                                                      | Grabs first model (could be an embedding model)                                                                                                                                                                                                           | Use user's `defaultModelProvider`/`defaultModelName` from AppSettings                                                                       |
| No custom systemPrompt                                                             | Pi base prompt has coding-agent noise                                                                                                                                                                                                                     | Always pass `resourceLoader: await createSystemPromptLoader(prompt, cwd)`                                                                   |
| Setting `session.agent.state.systemPrompt` or private `_baseSystemPrompt`          | Removed in pi v0.86 (read-only derived property)                                                                                                                                                                                                          | Use `createSystemPromptLoader` at session creation                                                                                          |
| Assigning `session.agent.state.messages`                                           | Since pi v0.87 the provider context comes from the `SessionManager` projection — the assignment compiles but no longer affects future requests                                                                                                            | Navigate with `session.navigateTree()`; for direct `sessionManager` mutations call `session.refreshContext()` after                         |
| `noTools: "builtin"` for text-only tasks                                           | Heavier than needed                                                                                                                                                                                                                                       | Use `noTools: "all"`                                                                                                                        |
| Activating `codemode` via `defaultTools` while passing `noTools`                   | Pi ignores `defaultTools` when `noTools` is set, and naming built-in tools would activate the _host's_ file/shell tools                                                                                                                                   | `startSessionExtensions(session)` after `createAgentSession`                                                                                |
| Never calling `session.bindExtensions()`                                           | Extensions never get `session_start`: no MCP connections, no codemode activation                                                                                                                                                                          | `startSessionExtensions(session)`                                                                                                           |
| Gating tools by wrapping their definitions                                         | Tools registered after the session (a plugin's, an MCP server's, codemode) never pass through a wrapper, so `ask`/`off` would be ignored                                                                                                                  | One `createToolApprovalExtension()` on `tool_call`                                                                                          |
| Letting the MCP extension read the host's `mcp.json` / `mcp-auth.json`             | Config and credentials belong to the machine's Pi install, not to a tenant                                                                                                                                                                                | `createUserMcpExtension(userId)` with `loadConfig`; override `logPath`/`openUrl`/`updateConfig`                                             |
| Giving a subagent its parent's coder policies                                      | `resolveCoderToolPolicies` opens `write`/`edit`, so a read-only role could edit the checkout                                                                                                                                                              | `resolveSubagentToolPolicies(role, options.toolPolicies)`, never the coder-resolved map                                                     |
| No timeout on non-streaming calls                                                  | Can hang indefinitely                                                                                                                                                                                                                                     | Always add a timeout (5min default)                                                                                                         |
| Returning `{ isError: true }` from a tool                                          | Pi's agent loop hardcodes `isError: false` for non-throwing results, so the failure reaches the model and the UI as a successful call                                                                                                                     | `throw new Error("…")` — the loop turns it into a flagged error result with the message                                                     |
| Omitting `settingsManager` from `createAgentSession`                               | Pi then reads the _host's_ `~/.pi/agent/settings.json`: thinking level, compaction budget, retries, image blocking, proxy, and a `packages` list it resolves (npm install!) on every session creation                                                     | Pass `createSessionSettings()` (`src/lib/pi/settings.ts`)                                                                                   |
| Passing `authStorage`/`modelRegistry` to `createAgentSession`                      | Deprecated API (pre-0.80.8)                                                                                                                                                                                                                               | Use `modelRuntime` instead                                                                                                                  |
| Returning `null` exit code from custom `BashOperations` for killed/failed commands | pi v0.86 treats null as failure ("Command terminated without an exit code"), not partial success                                                                                                                                                          | Throw `Error("aborted")` / `Error("timeout:<secs>")` for abort/timeout; keep null only when no exit code exists (e.g. container cleaned up) |
| Re-implementing a Pi helper from memory or from a port                             | `codemode-discovery.ts` used to carry a hand-ported BM25, tokenizer and namespace matcher, and it drifted: Pi v1.9.0 fixed `searchTools` ranking on a namespace's own words, which the port still did                                                     | Build the catalog and call Pi's `discover()` (`@earendil-works/pi-codemode/discovery`)                                                      |

## Custom BashOperations (Open Terminal)

`src/lib/sandbox/operations.ts` implements Pi's `BashOperations` against the
`sandbox-exec` service. The tool renders `exec` errors as tool output, so signal
failures through the SDK's conventions:

- **timeout** → throw `new Error(\`timeout:${seconds}\`)` → rendered as "Command timed out after N seconds" (output included)
- **abort** → throw `new Error("aborted")` → rendered as "Command aborted" (output included)
- **no exit code** → return `{ exitCode }` from the service's exit event

**Never forward the `env` the SDK hands `exec()`.** It is the _server's_
environment (`resolveSpawnContext` copies `process.env`), so passing it on ships
`DATABASE_URL`, `ENCRYPTION_KEY` and `SANDBOX_API_KEY` into the container, where
any command the model runs can read them. The sandbox operations pass only the
user's own variables (`resolveSandboxEnv`) as `docker exec`'s environment.

### Custom `ReadOperations` / `EditOperations`

`src/lib/sandbox/operations.ts` and `src/lib/pi/tools/infra-tools.ts` also
implement Pi's `ReadOperations` and `EditOperations`. The contract in pi 1.11 is
that an operation whose path names nothing rejects with `error.code === "ENOENT"`:
the multi-spelling path lookup only continues past a spelling that rejects with
that code, and any other rejection ends the lookup.
