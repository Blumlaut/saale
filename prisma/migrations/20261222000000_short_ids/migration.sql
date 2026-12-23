-- Short ids for app-owned rows.
--
-- Row ids were 25-character cuids; they are now 12 characters, minted
-- by the app (src/lib/ids.ts). This remaps every existing primary key
-- and every column that points at one, including the loose references
-- that carry no foreign key. Better-auth tables and singleton rows keep
-- their ids. Rows already on a short id are left alone, so a retry of
-- a failed run only moves what is left.

BEGIN;

-- old -> new for ChatSession
CREATE TEMP TABLE "id_map_ChatSession" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "ChatSession" WHERE length(id) <> 12;

-- old -> new for CoderProject
CREATE TEMP TABLE "id_map_CoderProject" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CoderProject" WHERE length(id) <> 12;

-- old -> new for CoderWorktree
CREATE TEMP TABLE "id_map_CoderWorktree" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CoderWorktree" WHERE length(id) <> 12;

-- old -> new for CoderPinnedThread
CREATE TEMP TABLE "id_map_CoderPinnedThread" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CoderPinnedThread" WHERE length(id) <> 12;

-- old -> new for CoderIssueTriage
CREATE TEMP TABLE "id_map_CoderIssueTriage" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CoderIssueTriage" WHERE length(id) <> 12;

-- old -> new for ChatMessage
CREATE TEMP TABLE "id_map_ChatMessage" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "ChatMessage" WHERE length(id) <> 12;

-- old -> new for ChatAttachment
CREATE TEMP TABLE "id_map_ChatAttachment" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "ChatAttachment" WHERE length(id) <> 12;

-- old -> new for Memory
CREATE TEMP TABLE "id_map_Memory" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "Memory" WHERE length(id) <> 12;

-- old -> new for Prompt
CREATE TEMP TABLE "id_map_Prompt" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "Prompt" WHERE length(id) <> 12;

-- old -> new for SharedPrompt
CREATE TEMP TABLE "id_map_SharedPrompt" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "shared_prompt" WHERE length(id) <> 12;

-- old -> new for EmailAccount
CREATE TEMP TABLE "id_map_EmailAccount" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "EmailAccount" WHERE length(id) <> 12;

-- old -> new for EmailMessage
CREATE TEMP TABLE "id_map_EmailMessage" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "EmailMessage" WHERE length(id) <> 12;

-- old -> new for Contact
CREATE TEMP TABLE "id_map_Contact" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "Contact" WHERE length(id) <> 12;

-- old -> new for QueueTask
CREATE TEMP TABLE "id_map_QueueTask" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "QueueTask" WHERE length(id) <> 12;

-- old -> new for TaskRun
CREATE TEMP TABLE "id_map_TaskRun" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "TaskRun" WHERE length(id) <> 12;

-- old -> new for AppSettings
CREATE TEMP TABLE "id_map_AppSettings" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "AppSettings" WHERE length(id) <> 12;

-- old -> new for InstanceSso
CREATE TEMP TABLE "id_map_InstanceSso" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "instance_sso" WHERE length(id) <> 12;

-- old -> new for PushSubscription
CREATE TEMP TABLE "id_map_PushSubscription" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "PushSubscription" WHERE length(id) <> 12;

-- old -> new for ProviderApiKey
CREATE TEMP TABLE "id_map_ProviderApiKey" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "provider_api_key" WHERE length(id) <> 12;

-- old -> new for CalendarAccount
CREATE TEMP TABLE "id_map_CalendarAccount" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CalendarAccount" WHERE length(id) <> 12;

-- old -> new for Calendar
CREATE TEMP TABLE "id_map_Calendar" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "Calendar" WHERE length(id) <> 12;

-- old -> new for CalendarEvent
CREATE TEMP TABLE "id_map_CalendarEvent" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CalendarEvent" WHERE length(id) <> 12;

-- old -> new for CalendarSubscription
CREATE TEMP TABLE "id_map_CalendarSubscription" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "CalendarSubscription" WHERE length(id) <> 12;

-- old -> new for Task
CREATE TEMP TABLE "id_map_Task" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "Task" WHERE length(id) <> 12;

-- old -> new for ScriptWatcher
CREATE TEMP TABLE "id_map_ScriptWatcher" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "ScriptWatcher" WHERE length(id) <> 12;

-- old -> new for ScriptWatcherTick
CREATE TEMP TABLE "id_map_ScriptWatcherTick" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "ScriptWatcherTick" WHERE length(id) <> 12;

-- old -> new for TelegramLink
CREATE TEMP TABLE "id_map_TelegramLink" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "TelegramLink" WHERE length(id) <> 12;

-- old -> new for TelegramOutboundMessage
CREATE TEMP TABLE "id_map_TelegramOutboundMessage" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "TelegramOutboundMessage" WHERE length(id) <> 12;

-- old -> new for TelegramChat
CREATE TEMP TABLE "id_map_TelegramChat" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "TelegramChat" WHERE length(id) <> 12;

-- old -> new for TelegramLinkCode
CREATE TEMP TABLE "id_map_TelegramLinkCode" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "TelegramLinkCode" WHERE length(id) <> 12;

-- old -> new for SandboxEnvVar
CREATE TEMP TABLE "id_map_SandboxEnvVar" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "SandboxEnvVar" WHERE length(id) <> 12;

-- old -> new for InfraMachine
CREATE TEMP TABLE "id_map_InfraMachine" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "InfraMachine" WHERE length(id) <> 12;

-- old -> new for McpServer
CREATE TEMP TABLE "id_map_McpServer" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "McpServer" WHERE length(id) <> 12;

-- old -> new for SharedMcpServer
CREATE TEMP TABLE "id_map_SharedMcpServer" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "shared_mcp_server" WHERE length(id) <> 12;

-- old -> new for InfraNote
CREATE TEMP TABLE "id_map_InfraNote" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "InfraNote" WHERE length(id) <> 12;

-- old -> new for UsageEvent
CREATE TEMP TABLE "id_map_UsageEvent" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "UsageEvent" WHERE length(id) <> 12;

-- old -> new for GithubInstallation
CREATE TEMP TABLE "id_map_GithubInstallation" ON COMMIT DROP AS
  SELECT id AS old_id, substr(md5(id || ':' || gen_random_uuid()::text), 1, 12) AS new_id FROM "GithubInstallation" WHERE length(id) <> 12;

ALTER TABLE "ChatSession" DROP CONSTRAINT IF EXISTS "ChatSession_projectId_fkey";
ALTER TABLE "ChatSession" DROP CONSTRAINT IF EXISTS "ChatSession_parentSessionId_fkey";
ALTER TABLE "CoderWorktree" DROP CONSTRAINT IF EXISTS "CoderWorktree_projectId_fkey";
ALTER TABLE "CoderWorktree" DROP CONSTRAINT IF EXISTS "CoderWorktree_sessionId_fkey";
ALTER TABLE "CoderPinnedThread" DROP CONSTRAINT IF EXISTS "CoderPinnedThread_projectId_fkey";
ALTER TABLE "CoderIssueTriage" DROP CONSTRAINT IF EXISTS "CoderIssueTriage_projectId_fkey";
ALTER TABLE "ChatMessage" DROP CONSTRAINT IF EXISTS "ChatMessage_sessionId_fkey";
ALTER TABLE "ChatRun" DROP CONSTRAINT IF EXISTS "ChatRun_sessionId_fkey";
ALTER TABLE "ChatAttachment" DROP CONSTRAINT IF EXISTS "ChatAttachment_messageId_fkey";
ALTER TABLE "EmailMessage" DROP CONSTRAINT IF EXISTS "EmailMessage_accountId_fkey";
ALTER TABLE "TaskRun" DROP CONSTRAINT IF EXISTS "TaskRun_taskId_fkey";
ALTER TABLE "Calendar" DROP CONSTRAINT IF EXISTS "Calendar_accountId_fkey";
ALTER TABLE "CalendarEvent" DROP CONSTRAINT IF EXISTS "CalendarEvent_calendarId_fkey";
ALTER TABLE "CalendarSubscription" DROP CONSTRAINT IF EXISTS "CalendarSubscription_calendarId_fkey";
ALTER TABLE "ScriptWatcher" DROP CONSTRAINT IF EXISTS "ScriptWatcher_sessionId_fkey";
ALTER TABLE "ScriptWatcher" DROP CONSTRAINT IF EXISTS "ScriptWatcher_originSessionId_fkey";
ALTER TABLE "ScriptWatcher" DROP CONSTRAINT IF EXISTS "ScriptWatcher_projectId_fkey";
ALTER TABLE "ScriptWatcherTick" DROP CONSTRAINT IF EXISTS "ScriptWatcherTick_watcherId_fkey";
ALTER TABLE "McpOAuthCredential" DROP CONSTRAINT IF EXISTS "McpOAuthCredential_serverId_fkey";
ALTER TABLE "InfraNote" DROP CONSTRAINT IF EXISTS "InfraNote_machineId_fkey";
ALTER TABLE "GithubInstallationAccess" DROP CONSTRAINT IF EXISTS "GithubInstallationAccess_installationId_fkey";

UPDATE "ChatSession" c SET "projectId" = m.new_id FROM "id_map_CoderProject" m WHERE c."projectId" = m.old_id;
UPDATE "ChatSession" c SET "parentSessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."parentSessionId" = m.old_id;
UPDATE "CoderWorktree" c SET "projectId" = m.new_id FROM "id_map_CoderProject" m WHERE c."projectId" = m.old_id;
UPDATE "CoderWorktree" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "CoderPinnedThread" c SET "projectId" = m.new_id FROM "id_map_CoderProject" m WHERE c."projectId" = m.old_id;
UPDATE "CoderIssueTriage" c SET "projectId" = m.new_id FROM "id_map_CoderProject" m WHERE c."projectId" = m.old_id;
UPDATE "ChatMessage" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "ChatRun" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "ChatAttachment" c SET "messageId" = m.new_id FROM "id_map_ChatMessage" m WHERE c."messageId" = m.old_id;
UPDATE "EmailMessage" c SET "accountId" = m.new_id FROM "id_map_EmailAccount" m WHERE c."accountId" = m.old_id;
UPDATE "TaskRun" c SET "taskId" = m.new_id FROM "id_map_QueueTask" m WHERE c."taskId" = m.old_id;
UPDATE "Calendar" c SET "accountId" = m.new_id FROM "id_map_CalendarAccount" m WHERE c."accountId" = m.old_id;
UPDATE "CalendarEvent" c SET "calendarId" = m.new_id FROM "id_map_Calendar" m WHERE c."calendarId" = m.old_id;
UPDATE "CalendarSubscription" c SET "calendarId" = m.new_id FROM "id_map_Calendar" m WHERE c."calendarId" = m.old_id;
UPDATE "ScriptWatcher" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "ScriptWatcher" c SET "originSessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."originSessionId" = m.old_id;
UPDATE "ScriptWatcher" c SET "projectId" = m.new_id FROM "id_map_CoderProject" m WHERE c."projectId" = m.old_id;
UPDATE "ScriptWatcherTick" c SET "watcherId" = m.new_id FROM "id_map_ScriptWatcher" m WHERE c."watcherId" = m.old_id;
UPDATE "McpOAuthCredential" c SET "serverId" = m.new_id FROM "id_map_McpServer" m WHERE c."serverId" = m.old_id;
UPDATE "InfraNote" c SET "machineId" = m.new_id FROM "id_map_InfraMachine" m WHERE c."machineId" = m.old_id;
UPDATE "GithubInstallationAccess" c SET "installationId" = m.new_id FROM "id_map_GithubInstallation" m WHERE c."installationId" = m.old_id;

UPDATE "Memory" c SET "source" = m.new_id FROM "id_map_ChatSession" m WHERE c."source" = m.old_id;
UPDATE "ChatMessage" c SET "parentMessageId" = m.new_id FROM "id_map_ChatMessage" m WHERE c."parentMessageId" = m.old_id;
UPDATE "ChatSession" c SET "originId" = m.new_id FROM "id_map_ScriptWatcher" m WHERE c."originId" = m.old_id;
UPDATE "Task" c SET "sourceEmailId" = m.new_id FROM "id_map_EmailMessage" m WHERE c."sourceEmailId" = m.old_id;
UPDATE "CalendarEvent" c SET "sourceEmailId" = m.new_id FROM "id_map_EmailMessage" m WHERE c."sourceEmailId" = m.old_id;
UPDATE "ScriptWatcher" c SET "stickySessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."stickySessionId" = m.old_id;
UPDATE "ScriptWatcherTick" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "TelegramLink" c SET "activeSessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."activeSessionId" = m.old_id;
UPDATE "TelegramOutboundMessage" c SET "sessionId" = m.new_id FROM "id_map_ChatSession" m WHERE c."sessionId" = m.old_id;
UPDATE "ChatRun" c SET "messageId" = m.new_id FROM "id_map_ChatMessage" m WHERE c."messageId" = m.old_id;

UPDATE "UsageEvent" c SET "refId" = m.new_id FROM "id_map_ChatSession" m WHERE c."refId" = m.old_id;

-- Job configs carry account and calendar ids inside their JSON, so they
-- follow the same remap. The two account maps are tried in turn: a given
-- old id belongs to one table or the other, never both.
UPDATE "QueueTask" c SET config = (c.config::jsonb || jsonb_build_object('accountId', m.new_id))::text FROM "id_map_EmailAccount" m WHERE c.config::jsonb ->> 'accountId' = m.old_id;
UPDATE "QueueTask" c SET config = (c.config::jsonb || jsonb_build_object('accountId', m.new_id))::text FROM "id_map_CalendarAccount" m WHERE c.config::jsonb ->> 'accountId' = m.old_id;
UPDATE "QueueTask" c SET config = (c.config::jsonb || jsonb_build_object('targetCalendarId', m.new_id))::text FROM "id_map_Calendar" m WHERE c.config::jsonb ->> 'targetCalendarId' = m.old_id;
UPDATE "UsageEvent" c SET "refId" = m.new_id FROM "id_map_TaskRun" m WHERE c."refId" = m.old_id;
UPDATE "UsageEvent" c SET "refId" = m.new_id FROM "id_map_ScriptWatcher" m WHERE c."refId" = m.old_id;
UPDATE "UsageEvent" c SET "refId" = m.new_id FROM "id_map_EmailMessage" m WHERE c."refId" = m.old_id;

UPDATE "ChatSession" c SET id = m.new_id FROM "id_map_ChatSession" m WHERE c.id = m.old_id;
UPDATE "CoderProject" c SET id = m.new_id FROM "id_map_CoderProject" m WHERE c.id = m.old_id;
UPDATE "CoderWorktree" c SET id = m.new_id FROM "id_map_CoderWorktree" m WHERE c.id = m.old_id;
UPDATE "CoderPinnedThread" c SET id = m.new_id FROM "id_map_CoderPinnedThread" m WHERE c.id = m.old_id;
UPDATE "CoderIssueTriage" c SET id = m.new_id FROM "id_map_CoderIssueTriage" m WHERE c.id = m.old_id;
UPDATE "ChatMessage" c SET id = m.new_id FROM "id_map_ChatMessage" m WHERE c.id = m.old_id;
UPDATE "ChatAttachment" c SET id = m.new_id FROM "id_map_ChatAttachment" m WHERE c.id = m.old_id;
UPDATE "Memory" c SET id = m.new_id FROM "id_map_Memory" m WHERE c.id = m.old_id;
UPDATE "Prompt" c SET id = m.new_id FROM "id_map_Prompt" m WHERE c.id = m.old_id;
UPDATE "shared_prompt" c SET id = m.new_id FROM "id_map_SharedPrompt" m WHERE c.id = m.old_id;
UPDATE "EmailAccount" c SET id = m.new_id FROM "id_map_EmailAccount" m WHERE c.id = m.old_id;
UPDATE "EmailMessage" c SET id = m.new_id FROM "id_map_EmailMessage" m WHERE c.id = m.old_id;
UPDATE "Contact" c SET id = m.new_id FROM "id_map_Contact" m WHERE c.id = m.old_id;
UPDATE "QueueTask" c SET id = m.new_id FROM "id_map_QueueTask" m WHERE c.id = m.old_id;
UPDATE "TaskRun" c SET id = m.new_id FROM "id_map_TaskRun" m WHERE c.id = m.old_id;
UPDATE "AppSettings" c SET id = m.new_id FROM "id_map_AppSettings" m WHERE c.id = m.old_id;
UPDATE "instance_sso" c SET id = m.new_id FROM "id_map_InstanceSso" m WHERE c.id = m.old_id;
UPDATE "PushSubscription" c SET id = m.new_id FROM "id_map_PushSubscription" m WHERE c.id = m.old_id;
UPDATE "provider_api_key" c SET id = m.new_id FROM "id_map_ProviderApiKey" m WHERE c.id = m.old_id;
UPDATE "CalendarAccount" c SET id = m.new_id FROM "id_map_CalendarAccount" m WHERE c.id = m.old_id;
UPDATE "Calendar" c SET id = m.new_id FROM "id_map_Calendar" m WHERE c.id = m.old_id;
UPDATE "CalendarEvent" c SET id = m.new_id FROM "id_map_CalendarEvent" m WHERE c.id = m.old_id;
UPDATE "CalendarSubscription" c SET id = m.new_id FROM "id_map_CalendarSubscription" m WHERE c.id = m.old_id;
UPDATE "Task" c SET id = m.new_id FROM "id_map_Task" m WHERE c.id = m.old_id;
UPDATE "ScriptWatcher" c SET id = m.new_id FROM "id_map_ScriptWatcher" m WHERE c.id = m.old_id;
UPDATE "ScriptWatcherTick" c SET id = m.new_id FROM "id_map_ScriptWatcherTick" m WHERE c.id = m.old_id;
UPDATE "TelegramLink" c SET id = m.new_id FROM "id_map_TelegramLink" m WHERE c.id = m.old_id;
UPDATE "TelegramOutboundMessage" c SET id = m.new_id FROM "id_map_TelegramOutboundMessage" m WHERE c.id = m.old_id;
UPDATE "TelegramChat" c SET id = m.new_id FROM "id_map_TelegramChat" m WHERE c.id = m.old_id;
UPDATE "TelegramLinkCode" c SET id = m.new_id FROM "id_map_TelegramLinkCode" m WHERE c.id = m.old_id;
UPDATE "SandboxEnvVar" c SET id = m.new_id FROM "id_map_SandboxEnvVar" m WHERE c.id = m.old_id;
UPDATE "InfraMachine" c SET id = m.new_id FROM "id_map_InfraMachine" m WHERE c.id = m.old_id;
UPDATE "McpServer" c SET id = m.new_id FROM "id_map_McpServer" m WHERE c.id = m.old_id;
UPDATE "shared_mcp_server" c SET id = m.new_id FROM "id_map_SharedMcpServer" m WHERE c.id = m.old_id;
UPDATE "InfraNote" c SET id = m.new_id FROM "id_map_InfraNote" m WHERE c.id = m.old_id;
UPDATE "UsageEvent" c SET id = m.new_id FROM "id_map_UsageEvent" m WHERE c.id = m.old_id;
UPDATE "GithubInstallation" c SET id = m.new_id FROM "id_map_GithubInstallation" m WHERE c.id = m.old_id;

ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_parentSessionId_fkey" FOREIGN KEY ("parentSessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CoderWorktree" ADD CONSTRAINT "CoderWorktree_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CoderWorktree" ADD CONSTRAINT "CoderWorktree_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CoderPinnedThread" ADD CONSTRAINT "CoderPinnedThread_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CoderIssueTriage" ADD CONSTRAINT "CoderIssueTriage_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ChatRun" ADD CONSTRAINT "ChatRun_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ChatAttachment" ADD CONSTRAINT "ChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "EmailAccount" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "TaskRun" ADD CONSTRAINT "TaskRun_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "QueueTask" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "Calendar" ADD CONSTRAINT "Calendar_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CalendarAccount" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CalendarEvent" ADD CONSTRAINT "CalendarEvent_calendarId_fkey" FOREIGN KEY ("calendarId") REFERENCES "Calendar" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "CalendarSubscription" ADD CONSTRAINT "CalendarSubscription_calendarId_fkey" FOREIGN KEY ("calendarId") REFERENCES "Calendar" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ScriptWatcher" ADD CONSTRAINT "ScriptWatcher_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "ScriptWatcher" ADD CONSTRAINT "ScriptWatcher_originSessionId_fkey" FOREIGN KEY ("originSessionId") REFERENCES "ChatSession" (id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE "ScriptWatcher" ADD CONSTRAINT "ScriptWatcher_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "CoderProject" (id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE "ScriptWatcherTick" ADD CONSTRAINT "ScriptWatcherTick_watcherId_fkey" FOREIGN KEY ("watcherId") REFERENCES "ScriptWatcher" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "McpOAuthCredential" ADD CONSTRAINT "McpOAuthCredential_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "McpServer" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "InfraNote" ADD CONSTRAINT "InfraNote_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "InfraMachine" (id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "GithubInstallationAccess" ADD CONSTRAINT "GithubInstallationAccess_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "GithubInstallation" (id) ON UPDATE CASCADE ON DELETE CASCADE;

COMMIT;
