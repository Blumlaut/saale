/**
 * A workspace living in the app's own uploads volume.
 *
 * This is the fallback when Open Terminal is not configured. the same directory
 * the chat upload and `show_file` routes use. so a deployment without the
 * terminal container still gets a working file browser for its users.
 *
 * The path guard alone is not enough here. It is textual, so a symlink *inside*
 * the volume pointing at `/etc` would resolve inside the root and then be
 * followed by the kernel. Where a sandbox account is protected by its own
 * permissions, this backend runs as the app's own user, so every path is
 * checked again against the *real* root after `realpath`. including the nearest
 * existing ancestor of a path that does not exist yet (an upload destination).
 *
 * The reads below carry `turbopackIgnore` comments to opt out of build-time
 * filesystem tracing. The root is only known at runtime, so the tracer cannot
 * scope the paths and would otherwise copy the whole project into the server
 * output. Writes need no opt-out: the tracer only widens the output for reads.
 *
 * `confineTo` narrows the provider to a few directories inside the root: a
 * member of a shared project reaches its folders and nothing else.
 */

import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { FileNotFoundError, FilePathEscapeError, isNotFoundError } from "./errors";
import { resolveMimeType } from "./mime";
import { dirName, isWithinRoot, requireWithinRoot } from "./paths";
import { chownOwned, mkdirOwned } from "./ownership";
import { MAX_LISTING_ENTRIES } from "./config";
import type { FileProvider, RawListing } from "./provider";
import type { FileBytes, FileStat } from "./types";

export function createLocalFileProvider(options: {
  root: string;
  /** Owner given to everything this provider creates (a sandbox container's account). */
  owner?: { uid: number; gid: number } | null;
  /**
   * Directories below `root` this provider may reach. Everything else, in the
   * root or outside it, is refused. A member of a shared project gets one of
   * these per folder the project owns, so the owner's other files stay out of
   * reach.
   */
  confineTo?: readonly string[];
}): FileProvider {
  const root = options.root;
  const owner = options.owner ?? null;
  const confined = options.confineTo?.length
    ? options.confineTo.map((dir) => requireWithinRoot(root, dir))
    : null;

  /**
   * The root's real path, created if missing. Memoized: `realpath` on every
   * request would be a syscall per call for a value that only changes if
   * someone replaces the directory under us.
   */
  let realRootPromise: Promise<string> | null = null;
  function realRoot(): Promise<string> {
    realRootPromise ??= (async () => {
      await fs.mkdir(root, { recursive: true });
      return fs.realpath(root);
    })().catch((err) => {
      // A failure must not be cached, or one bad moment bricks the workspace.
      realRootPromise = null;
      throw err;
    });
    return realRootPromise;
  }

  /** The real paths of the confined directories, resolved the same way. */
  let realConfinedPromise: Promise<string[]> | null = null;
  function realConfined(): Promise<string[]> {
    if (!confined) return Promise.resolve([]);
    realConfinedPromise ??= Promise.all(confined.map((dir) => realOfPath(dir))).catch((err) => {
      realConfinedPromise = null;
      throw err;
    });
    return realConfinedPromise;
  }

  /**
   * A path's real directory, with the missing tail left as written.
   *
   * The nearest existing ancestor is what gets resolved, which is the case that
   * matters for a folder that is about to be created.
   */
  async function realOfPath(target: string): Promise<string> {
    let probe = target;
    for (;;) {
      try {
        const real = await fs.realpath(probe);
        return probe === target ? real : path.join(real, target.slice(probe.length + 1));
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        const parent = dirName(probe);
        if (parent === probe) throw new FileNotFoundError(target);
        probe = parent;
      }
    }
  }

  /**
   * Resolve `target` through the filesystem and refuse anything that lands
   * outside the real root, or outside the directories this provider is confined
   * to.
   *
   * Checking the real path is what keeps a symlink from stepping over the line
   * the textual path guard drew.
   */
  async function resolveReal(target: string): Promise<string> {
    const base = await realRoot();
    const real = await realOfPath(target);
    // The whole subtree of a legitimate symlink is fine. Leaving the root
    // through one is not.
    if (!isWithinRoot(base, real)) throw new FilePathEscapeError(target);
    if (confined) {
      const allowed = await realConfined();
      if (!allowed.some((dir) => isWithinRoot(dir, real))) throw new FilePathEscapeError(target);
    }
    return real;
  }

  /** A confined root cannot be removed or moved away from under the provider. */
  async function assertNotConfinedRoot(real: string): Promise<void> {
    if (!confined) return;
    const allowed = await realConfined();
    if (allowed.includes(real)) throw new FilePathEscapeError(real);
  }

  const provider: FileProvider = {
    root,

    async list(dir: string): Promise<RawListing> {
      // The root is created on demand by `resolveReal`, so listing a workspace
      // that was never written to yields an empty folder. A *sub*directory that
      // is missing stays an ENOENT, which the route turns into the same 404 the
      // terminal backend produces. the two must not disagree about a folder
      // that an agent deleted.
      const realDir = await resolveReal(dir);

      const dirents = await fs.readdir(/* turbopackIgnore: true */ realDir, {
        withFileTypes: true,
      });
      // One row past the limit is enough for the caller to see it was cut.
      const capped = dirents.slice(0, MAX_LISTING_ENTRIES + 1);
      const entries = await Promise.all(
        capped.map(async (dirent) => {
          const full = path.join(/* turbopackIgnore: true */ realDir, dirent.name);
          // A name that vanished between the read and the stat is simply gone;
          // anything else (a permission error, a dead mount) still hides the
          // row, so it is logged rather than passed off as a missing file.
          const stats = await fs.stat(/* turbopackIgnore: true */ full).catch((err) => {
            if (!isNotFoundError(err)) {
              console.error(`Failed to stat ${full} while listing a directory:`, err);
            }
            return null;
          });
          if (!stats) return null;
          return {
            name: dirent.name,
            kind: (stats.isDirectory() ? "directory" : "file") as "file" | "directory",
            size: stats.size,
            modified: stats.mtimeMs,
            writable: true,
          };
        }),
      );

      return { entries: entries.filter((entry) => entry !== null), writable: true };
    },

    async stat(target: string): Promise<FileStat | null> {
      try {
        const stats = await fs.stat(/* turbopackIgnore: true */ await resolveReal(target));
        return {
          kind: stats.isDirectory() ? "directory" : "file",
          size: stats.size,
          modified: stats.mtimeMs,
          writable: true,
        };
      } catch (err) {
        if (isNotFoundError(err)) return null;
        throw err;
      }
    },

    async read(target: string): Promise<FileBytes> {
      const real = await resolveReal(target);
      const stats = await fs.stat(/* turbopackIgnore: true */ real);
      if (stats.isDirectory()) throw new FileNotFoundError(target);
      const buffer = await fs.readFile(/* turbopackIgnore: true */ real);
      return { buffer, mimeType: resolveMimeType(path.basename(real)) };
    },

    async openReadStream(target: string): Promise<ReadableStream<Uint8Array>> {
      const real = await resolveReal(target);
      const stats = await fs.stat(/* turbopackIgnore: true */ real);
      if (stats.isDirectory()) throw new FileNotFoundError(target);
      return Readable.toWeb(
        createReadStream(/* turbopackIgnore: true */ real),
      ) as ReadableStream<Uint8Array>;
    },

    async write(target: string, data: Buffer): Promise<void> {
      const real = await resolveReal(target);
      // The parent may be a folder the caller just created; create it here too
      // so a write into a fresh tree is not a special case.
      await mkdirOwned(dirName(real), owner);
      await fs.writeFile(real, data);
      await chownOwned(real, owner);
    },

    async append(target: string, data: Buffer): Promise<void> {
      const real = await resolveReal(target);
      await mkdirOwned(dirName(real), owner);
      await fs.appendFile(real, data);
      await chownOwned(real, owner);
    },

    async copy(from: string, to: string): Promise<void> {
      const source = await resolveReal(from);
      const destination = await resolveReal(to);
      await mkdirOwned(dirName(destination), owner);
      await fs.copyFile(source, destination);
      await chownOwned(destination, owner);
    },

    async createDirectory(target: string): Promise<void> {
      await mkdirOwned(await resolveReal(target), owner);
    },

    async rename(from: string, to: string): Promise<void> {
      const source = await resolveReal(from);
      const destination = await resolveReal(to);
      await assertNotConfinedRoot(source);
      await assertNotConfinedRoot(destination);
      await mkdirOwned(dirName(destination), owner);
      await fs.rename(source, destination);
      await chownOwned(destination, owner);
    },

    async remove(target: string): Promise<void> {
      const real = await resolveReal(target);
      await assertNotConfinedRoot(real);
      // Deleting something already gone is the outcome the caller wanted.
      await fs.rm(real, { recursive: true, force: true });
    },
  };

  return provider;
}
