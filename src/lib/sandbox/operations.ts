/**
 * Pi operations backed by a sandbox workspace.
 *
 * Commands go to the `sandbox-exec` service; files are read and written
 * directly, because the volume is mounted at the same path on both sides. That
 * split is the point: reading a file needs no round trip, and the round trip
 * only exists where a process really has to run.
 *
 * File paths are confined twice: textually against the workspace root, then
 * through `realpath` inside the provider, so a symlink a tenant creates cannot
 * reach another tenant's directory.
 */

import type {
  BashOperations,
  EditOperations,
  ReadOperations,
  WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { detectImageMimeTypeFromBuffer, IMAGE_SNIFF_BYTES } from "@/lib/image-sniff";
import { createLocalFileProvider } from "@/lib/files/local-provider";
import { FileNotFoundError, FilePathEscapeError } from "@/lib/files/errors";
import { isWithinRoot, requireWithinRoot } from "@/lib/files/paths";
import type { FileProvider } from "@/lib/files/provider";
import { kill, exec as sandboxExec } from "./client";
import { WORKSPACE_TMP_DIR, workspaceOwner } from "./workspace";

/**
 * The variables one command runs with: a fixed set, or a function when they
 * change while the session lives (the model a chat is answering with).
 */
export type SandboxEnv =
  Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);

export interface SandboxOperationsOptions {
  /** The workspace every command and every path belongs to. */
  identity: string;
  /** Absolute workspace root. */
  root: string;
  /** Variables injected into every command. */
  env?: SandboxEnv | undefined;
  /** Directories outside the workspace a read may reach, read-only: the app's own skills. */
  extraReadRoots?: string[] | undefined;
}

export interface SandboxOperations {
  bash: BashOperations;
  read: ReadOperations;
  write: WriteOperations;
  edit: EditOperations;
}

/** The provider serves the workspace with the same hardening the browser gets. */
export function createWorkspaceProvider(root: string): FileProvider {
  return createLocalFileProvider({ root, owner: workspaceOwner() });
}

export function createSandboxOperations(options: SandboxOperationsOptions): SandboxOperations {
  const { identity, root, env } = options;
  const files = createWorkspaceProvider(root);
  const readRoots = [root, ...(options.extraReadRoots ?? [])];
  // An extra root reads through its own provider, so the realpath guard a
  // workspace gets applies there too.
  const extraProviders = new Map<string, FileProvider>();

  function providerFor(dir: string): FileProvider {
    if (dir === root) return files;
    let provider = extraProviders.get(dir);
    if (!provider) {
      provider = createWorkspaceProvider(dir);
      extraProviders.set(dir, provider);
    }
    return provider;
  }

  const escaped = (err: FilePathEscapeError): Error =>
    new Error(
      `${err.message}. Write scratch files under ${WORKSPACE_TMP_DIR}/ in the working directory: they are emptied automatically.`,
    );

  const confined = (base: string, path: string): string => {
    try {
      return requireWithinRoot(base, path);
    } catch (err) {
      if (!(err instanceof FilePathEscapeError)) throw err;
      throw escaped(err);
    }
  };

  const inside = (path: string): string => confined(root, path);

  /** The file a read names, and the provider that serves it: the workspace or an extra root. */
  function readable(absolutePath: string): { provider: FileProvider; path: string } {
    for (const dir of readRoots) {
      if (isWithinRoot(dir, absolutePath)) {
        return { provider: providerFor(dir), path: confined(dir, absolutePath) };
      }
    }
    throw escaped(new FilePathEscapeError(absolutePath));
  }

  async function readFileOp(absolutePath: string): Promise<Buffer> {
    const target = readable(absolutePath);
    const bytes = await target.provider.read(target.path);
    return Buffer.from(bytes.buffer);
  }

  async function accessOp(absolutePath: string): Promise<void> {
    const target = readable(absolutePath);
    if ((await target.provider.stat(target.path)) === null) {
      throw Object.assign(
        new Error(`ENOENT: no such file or directory, access '${absolutePath}'`),
        { code: "ENOENT" },
      );
    }
  }

  /** The file's bytes, one chunk at a time, so a large file is never held whole. */
  async function* readChunks(
    absolutePath: string,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<Uint8Array> {
    const target = readable(absolutePath);
    const reader = (await target.provider.openReadStream(target.path)).getReader();
    try {
      while (!signal?.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        yield value;
      }
    } finally {
      await reader.cancel().catch((err) => {
        console.error(`Failed to close ${absolutePath}:`, err);
      });
    }
  }

  /** The first `bytes` of a file, which is enough to name an image's format. */
  async function readHeadOp(absolutePath: string, bytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of readChunks(absolutePath, undefined)) {
      chunks.push(Buffer.from(chunk));
      size += chunk.length;
      if (size >= bytes) break;
    }
    return Buffer.concat(chunks).subarray(0, bytes);
  }

  const bash: BashOperations = {
    exec: async (command, requestedCwd, context) => {
      const { onData, signal, timeout } = context;

      // Pi hands us the session cwd, which is the workspace; anything else is
      // an app path that means nothing inside the container.
      const cwd =
        requestedCwd && (requestedCwd === root || requestedCwd.startsWith(`${root}/`))
          ? requestedCwd
          : root;

      // The timeout comes from the model's tool arguments, so a negative or
      // non-finite value must not arm a deadline that expires instantly.
      const timeoutSeconds =
        typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
          ? timeout
          : undefined;

      let exitCode: number | null = null;

      // Resolved per command, so a getter sees the state at this moment.
      const vars = typeof env === "function" ? await env() : env;

      // Git has no terminal to answer a credential prompt in a container, so
      // keep it from opening /dev/tty (which fails with "No such device or
      // address") and fail fast instead. User variables still win on conflict.
      const commandEnv = {
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_PAGER: "cat",
        LC_ALL: "C",
        ...(vars ?? {}),
      };

      try {
        for await (const event of sandboxExec({
          identity,
          command,
          cwd,
          ...(Object.keys(commandEnv).length > 0 ? { env: commandEnv } : {}),
          ...(timeoutSeconds ? { timeoutSeconds } : {}),
          ...(signal ? { signal } : {}),
        })) {
          if (event.type === "chunk") onData(event.data);
          if (event.type === "exit") {
            if (event.timedOut) throw new Error(`timeout:${timeoutSeconds}`);
            exitCode = event.exitCode;
          }
        }
      } catch (err) {
        if (signal?.aborted) throw new Error("aborted");
        throw err;
      }

      return { exitCode };
    },
  };

  const read: ReadOperations = {
    readFile: readFileOp,
    access: accessOp,
    createReadStream: (absolutePath, options) => readChunks(absolutePath, options.signal),
    detectImageMimeType: async (absolutePath) => {
      try {
        return detectImageMimeTypeFromBuffer(await readHeadOp(absolutePath, IMAGE_SNIFF_BYTES));
      } catch (err) {
        if (err instanceof FileNotFoundError) return null;
        console.error(`Failed to sniff ${absolutePath}:`, err);
        return null;
      }
    },
  };

  const write: WriteOperations = {
    writeFile: async (absolutePath, content) => {
      await files.write(inside(absolutePath), Buffer.from(content));
    },
    mkdir: async (dir) => {
      await files.createDirectory(inside(dir));
    },
  };

  const edit: EditOperations = {
    readFile: readFileOp,
    writeFile: async (absolutePath, content) => {
      await files.write(inside(absolutePath), Buffer.from(content));
    },
    access: accessOp,
  };

  return { bash, read, write, edit };
}

/** Kill a running command (exported for callers that hold an exec id). */
export { kill as killSandboxExec };
