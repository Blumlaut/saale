/**
 * The rows one session build reads, held for the build's duration.
 *
 * A build asks for the same handful of rows from many helpers: the account's
 * role decides its features, the settings rows shape its prompt, tools, model
 * and gate. Each helper used to query its own copy. This holds one read of
 * each row and hands it to every reader in the build.
 *
 * Lifetime is one build: create it at the entry point, pass it down, drop it.
 * Nothing here is cached across builds, and every read still carries the
 * userId — a context belongs to one account and is never shared between two.
 */

import type { AdminSettings, AppSettings, McpServer, SharedMcpServer, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ensureUserSettings, readAdminSettings } from "@/lib/settings/update";
import { readEndpointRows, type EndpointRow } from "@/lib/providers/endpoint";
import { readUserMcpRows } from "@/lib/mcp/servers";
import { decryptSandboxEnvRows, readSandboxEnvRows } from "@/lib/sandbox/env";
import type { McpScope } from "@/lib/mcp/shared";

/** The account's sandbox variables: names for the prompt, values for the exec. */
export interface SessionSandboxEnv {
  /** Variable names in the order the prompt lists them. */
  names: string[];
  /** Decrypted values; a row that will not decrypt is skipped, as resolveSandboxEnv does. */
  env: Record<string, string>;
}

/** The enabled MCP server rows of one scope. */
export interface SessionMcpRows {
  own: McpServer[];
  shared: SharedMcpServer[];
}

export interface SessionBuildContext {
  readonly userId: string;
  /** The account's row, or null when the account is gone. */
  user(): Promise<User | null>;
  /**
   * The account's settings row, created with defaults on first read, exactly
   * where `readStoredGithubSource` used to create it.
   */
  appSettings(): Promise<AppSettings>;
  /**
   * The instance settings row, null when no admin has opened the instance yet.
   * Build-time reads never create it.
   */
  adminSettings(): Promise<AdminSettings | null>;
  /** The provider key rows of the account's scope, its own first. */
  endpointRows(): Promise<EndpointRow[]>;
  /** The account's sandbox variables, read and decrypted once. */
  sandboxEnv(): Promise<SessionSandboxEnv>;
  /** The enabled MCP server rows of one scope, a project's among them when set. */
  mcpRows(scope: McpScope, projectId?: string | null): Promise<SessionMcpRows>;
}

/**
 * One read per build. A failed read is not remembered: the next caller queries
 * again, so one bad row does not decide what every later reader sees.
 */
function memo<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      pending = load().catch((err: unknown) => {
        pending = null;
        throw err;
      });
    }
    return pending;
  };
}

export function createSessionBuildContext(userId: string): SessionBuildContext {
  const user = memo(() => prisma.user.findUnique({ where: { id: userId } }));
  const appSettings = memo(() => ensureUserSettings(userId));
  const adminSettings = memo(() => readAdminSettings());
  const endpointRows = memo(() => readEndpointRows({ kind: "user", userId }));
  const sandboxEnv = memo(async () => {
    const rows = await readSandboxEnvRows(userId);
    return { names: rows.map((row) => row.name), env: decryptSandboxEnvRows(userId, rows) };
  });

  const mcpByScope = new Map<string, Promise<SessionMcpRows>>();

  return {
    userId,
    user,
    appSettings,
    adminSettings,
    endpointRows,
    sandboxEnv,
    mcpRows(scope, projectId) {
      // One read per project the build reaches: a regular chat and a project
      // chat ask for different rows.
      const key = `${scope}|${projectId ?? ""}`;
      let pending = mcpByScope.get(key);
      if (!pending) {
        pending = readUserMcpRows(userId, scope, projectId).catch((err: unknown) => {
          mcpByScope.delete(key);
          throw err;
        });
        mcpByScope.set(key, pending);
      }
      return pending;
    },
  };
}
