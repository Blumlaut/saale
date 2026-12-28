/**
 * Handing created files and directories to the account that runs commands.
 *
 * The app writes as root; a container running as `agent` cannot edit a
 * root-owned file or write inside a root-owned directory. Both the workspace
 * helpers and the local file provider create paths a container has to use, so
 * the ownership step lives here once.
 */

import fs from "node:fs/promises";
import { isNotFoundError } from "./errors";
import { dirName } from "./paths";

/** The account that owns what the app creates. */
export interface FileOwner {
  uid: number;
  gid: number;
}

/**
 * Hand `target` to `owner`.
 *
 * Without CAP_CHOWN the file is still usable where it is, so a refusal here is
 * a line in the log rather than a failed upload.
 */
export async function chownOwned(target: string, owner: FileOwner | null): Promise<void> {
  if (!owner) return;
  try {
    await fs.chown(/* turbopackIgnore: true */ target, owner.uid, owner.gid);
  } catch (err) {
    console.error(`Failed to hand ${target} to ${owner.uid}:${owner.gid}:`, err);
  }
}

/**
 * `mkdir -p`, handing every directory it had to create to `owner`.
 *
 * A file's owner is not enough: a directory the app created as root and left
 * root-owned stops the container's account from writing inside it at all, so
 * the whole chain it made belongs to that account.
 */
export async function mkdirOwned(
  target: string,
  owner: FileOwner | null,
  options: { mode?: number | undefined } = {},
): Promise<void> {
  const created: string[] = [];
  let probe = target;
  for (;;) {
    try {
      await fs.stat(/* turbopackIgnore: true */ probe);
      break;
    } catch (err) {
      if (!isNotFoundError(err)) throw err;
      created.push(probe);
    }
    const parent = dirName(probe);
    if (parent === probe) break;
    probe = parent;
  }

  await fs.mkdir(/* turbopackIgnore: true */ target, {
    recursive: true,
    ...(options.mode ? { mode: options.mode } : {}),
  });
  // `mkdir` masks the mode with the process umask, so a deployment running under
  // 022 would get 0750 and a group that cannot write.
  if (options.mode) await fs.chmod(target, options.mode);
  for (const dir of created.reverse()) await chownOwned(dir, owner);
}
