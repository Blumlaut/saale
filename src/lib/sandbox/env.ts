/**
 * Per-user environment variables for an identity's commands.
 *
 * A user's rows are the only source: nothing from the app's own environment is
 * forwarded, so `DATABASE_URL`, `ENCRYPTION_KEY` and `SANDBOX_API_KEY` stay
 * where they are. Values are decrypted once per exec, passed to the service,
 * and never stored on a session, a prompt or a log line.
 *
 * Every read and write here filters `userId`. A background job resolves from
 * `task.userId`, so the same function cannot reach another user's values.
 */

import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { evictUserSessions } from "@/lib/pi/agent-pool";
import type { SessionBuildContext } from "@/lib/session-context";
import { envNameError, envValueError, isValidEnvName } from "./env-rules";
import { newId } from "@/lib/ids";

/** Variables one identity may carry. */
export const MAX_ENV_VARS = 32;

/** Total plaintext bytes across an identity's variables. */
export const MAX_ENV_TOTAL_BYTES = 32 * 1024;

/** Raised for a name or value the API refuses to store. */
export class SandboxEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxEnvError";
  }
}

export { isValidEnvName };

/** The name, or a throw. */
export function requireEnvName(name: unknown): string {
  const error = envNameError(name);
  if (error) throw new SandboxEnvError(error);
  return name as string;
}

/** Refuse a value that would not survive a single environment entry. */
export function requireEnvValue(value: unknown): string {
  const error = envValueError(value, MAX_ENV_TOTAL_BYTES);
  if (error) throw new SandboxEnvError(error);
  return value as string;
}

/** The rows in both shapes: names for the prompt, values for the exec. */
export async function readSandboxEnvRows(userId: string) {
  return prisma.sandboxEnvVar.findMany({
    where: { userId },
    select: { name: true, encryptedValue: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Decrypt rows, skipping and logging one that will not: a single bad value
 * must not take every command down with it.
 */
export function decryptSandboxEnvRows(
  userId: string,
  rows: ReadonlyArray<{ name: string; encryptedValue: string }>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const row of rows) {
    try {
      env[row.name] = decrypt(row.encryptedValue);
    } catch (err) {
      console.error(`Failed to decrypt sandbox variable ${row.name} for ${userId}:`, err);
    }
  }
  return env;
}

/** Names only. what the API returns and the prompt lists. */
export async function listSandboxEnvNames(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<string[]> {
  if (ctx) return (await ctx.sandboxEnv()).names;
  const rows = await prisma.sandboxEnvVar.findMany({
    where: { userId },
    select: { name: true },
    orderBy: { name: "asc" },
  });
  return rows.map((row) => row.name);
}

/**
 * The variables for one exec.
 *
 * A row that will not decrypt is skipped and logged: one bad value must not
 * take every command down with it.
 */
export async function resolveSandboxEnv(
  userId: string,
  ctx?: SessionBuildContext,
): Promise<Record<string, string>> {
  if (ctx) return (await ctx.sandboxEnv()).env;
  const rows = await readSandboxEnvRows(userId);
  return decryptSandboxEnvRows(userId, rows);
}

/**
 * One variable's value, for a command that needs a single credential.
 *
 * A row that will not decrypt is null, like a value that was never set.
 */
export async function resolveSandboxEnvVar(userId: string, name: string): Promise<string | null> {
  const row = await prisma.sandboxEnvVar
    .findUnique({ where: { userId_name: { userId, name } }, select: { encryptedValue: true } })
    .catch((err: unknown) => {
      console.error(`Failed to read sandbox variable ${name} for ${userId}:`, err);
      return null;
    });
  if (!row) return null;

  try {
    return decrypt(row.encryptedValue);
  } catch (err) {
    console.error(`Failed to decrypt sandbox variable ${name} for ${userId}:`, err);
    return null;
  }
}

async function assertBudget(userId: string, extra: Record<string, string>): Promise<void> {
  const rows = await prisma.sandboxEnvVar.findMany({
    where: { userId },
    select: { name: true, encryptedValue: true },
  });
  const replaced = rows.filter((row) => row.name in extra).length;
  if (rows.length - replaced + Object.keys(extra).length > MAX_ENV_VARS) {
    throw new SandboxEnvError(`At most ${MAX_ENV_VARS} variables are allowed`);
  }

  let total = 0;
  for (const row of rows) {
    if (row.name in extra) continue;
    try {
      total += Buffer.byteLength(decrypt(row.encryptedValue), "utf8");
    } catch (err) {
      console.error(`Failed to decrypt sandbox variable ${row.name} while checking its size:`, err);
    }
  }
  for (const value of Object.values(extra)) total += Buffer.byteLength(value, "utf8");
  if (total > MAX_ENV_TOTAL_BYTES) {
    throw new SandboxEnvError(`Variables cannot exceed ${MAX_ENV_TOTAL_BYTES} bytes in total`);
  }
}

/**
 * Store a value and rebuild the user's pooled sessions, so the next prompt
 * names the new variable.
 */
export async function setSandboxEnvVar(userId: string, name: string, value: string): Promise<void> {
  const key = requireEnvName(name);
  const plaintext = requireEnvValue(value);
  await assertBudget(userId, { [key]: plaintext });

  await prisma.sandboxEnvVar.upsert({
    where: { userId_name: { userId, name: key } },
    create: { id: newId(), userId, name: key, encryptedValue: encrypt(plaintext) },
    update: { encryptedValue: encrypt(plaintext) },
  });

  await evictUserSessions(userId);
}

/** Remove a variable and rebuild the user's pooled sessions. */
export async function deleteSandboxEnvVar(userId: string, name: string): Promise<boolean> {
  const key = requireEnvName(name);
  const { count } = await prisma.sandboxEnvVar.deleteMany({ where: { userId, name: key } });
  if (count > 0) await evictUserSessions(userId);
  return count > 0;
}
