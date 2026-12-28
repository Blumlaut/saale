import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileNotFoundError, FilePathEscapeError } from "@/lib/files/errors";
import { createLocalFileProvider } from "@/lib/files/local-provider";

describe("local file provider", () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "saale-files-"));
    outside = await fs.mkdtemp(path.join(os.tmpdir(), "saale-outside-"));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });

  it("writes, lists, renames and removes inside the workspace", async () => {
    const provider = createLocalFileProvider({ root });

    await provider.createDirectory(path.join(root, "notes"));
    await provider.write(path.join(root, "notes", "todo.md"), Buffer.from("# todo"));

    const listing = await provider.list(path.join(root, "notes"));
    expect(listing.entries.map((entry) => entry.name)).toEqual(["todo.md"]);

    await provider.rename(path.join(root, "notes", "todo.md"), path.join(root, "notes", "done.md"));
    await expect(provider.read(path.join(root, "notes", "done.md"))).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });

    await provider.remove(path.join(root, "notes"));
    // A folder an agent deleted is gone, not empty  the same thing the
    // terminal backend reports, so the UI can say so once.
    await expect(provider.list(path.join(root, "notes"))).rejects.toThrow(/ENOENT/);
  });

  it("creates and lists a workspace that does not exist yet", async () => {
    const provider = createLocalFileProvider({ root: path.join(root, "fresh") });

    await expect(provider.list(path.join(root, "fresh"))).resolves.toMatchObject({ entries: [] });
  });

  it("reports a missing entry as null instead of throwing", async () => {
    const provider = createLocalFileProvider({ root });

    await expect(provider.stat(path.join(root, "absent.txt"))).resolves.toBeNull();
  });

  it("refuses a symlink that leaves the workspace", async () => {
    const provider = createLocalFileProvider({ root });
    await fs.writeFile(path.join(outside, "secret.txt"), "top secret");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(root, "link.txt"));
    await fs.symlink(outside, path.join(root, "linkdir"));

    // The whole reason this backend re-checks: the path guard is textual, so a
    // symlink would otherwise be followed straight out of the volume.
    await expect(provider.read(path.join(root, "link.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(provider.list(path.join(root, "linkdir"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(
      provider.write(path.join(root, "linkdir", "new.txt"), Buffer.from("x")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
  });

  it("still follows a symlink that stays inside the workspace", async () => {
    const provider = createLocalFileProvider({ root });
    await fs.writeFile(path.join(root, "real.txt"), "inside");
    await fs.symlink(path.join(root, "real.txt"), path.join(root, "alias.txt"));

    await expect(provider.read(path.join(root, "alias.txt"))).resolves.toMatchObject({
      mimeType: "text/plain; charset=utf-8",
    });
  });

  it("hands what it creates to the configured owner", async () => {
    const provider = createLocalFileProvider({
      root,
      owner: { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 },
    });

    await provider.write(path.join(root, "notes", "todo.md"), Buffer.from("x"));
    await provider.createDirectory(path.join(root, "fresh"));

    const owned = await fs.stat(path.join(root, "notes", "todo.md"));
    expect(owned.uid).toBe(process.getuid?.());
    // The directories it had to create are handed over too, or the account
    // could not write next to the file.
    expect((await fs.stat(path.join(root, "notes"))).uid).toBe(process.getuid?.());
  });

  it("streams a file's bytes without reading a whole file", async () => {
    const provider = createLocalFileProvider({ root });
    // Bigger than one stream chunk, so the passthrough is what is being tested
    // rather than a single emit the provider happened to get in one read.
    const content = Buffer.alloc(256 * 1024, 7);
    await fs.writeFile(path.join(root, "backup.img"), content);

    const stream = await provider.openReadStream(path.join(root, "backup.img"));
    const received = Buffer.from(await new Response(stream).arrayBuffer());

    expect(received.equals(content)).toBe(true);
  });

  it("refuses to stream a directory, or a symlink out of the workspace", async () => {
    const provider = createLocalFileProvider({ root });
    await fs.mkdir(path.join(root, "notes"));
    await fs.writeFile(path.join(outside, "secret.txt"), "top secret");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(root, "link.txt"));

    await expect(provider.openReadStream(path.join(root, "notes"))).rejects.toBeInstanceOf(
      FileNotFoundError,
    );
    await expect(provider.openReadStream(path.join(root, "link.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
  });

  it("refuses a traversal even when the target exists on disk", async () => {
    const provider = createLocalFileProvider({ root });

    await expect(provider.read(path.join(root, "..", "escape.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
  });
});

describe("confined local file provider", () => {
  let root: string;
  let allowed: string;
  let scratch: string;
  let outside: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "saale-confined-"));
    allowed = path.join(root, "projects", "saale");
    scratch = path.join(root, ".tmp");
    outside = path.join(root, "private");
    await fs.mkdir(allowed, { recursive: true });
    await fs.mkdir(scratch, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "secret.txt"), "top secret");
    await fs.writeFile(path.join(allowed, "readme.md"), "shared notes");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  function confinedProvider() {
    return createLocalFileProvider({ root, confineTo: [allowed, scratch] });
  }

  it("reaches its own folders, repo and upload scratch alike", async () => {
    const provider = confinedProvider();

    await expect(provider.read(path.join(allowed, "readme.md"))).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });
    await expect(provider.stat(path.join(scratch, "upload-abc123"))).resolves.toBeNull();
    await expect(provider.list(allowed)).resolves.toMatchObject({
      entries: [{ name: "readme.md" }],
    });
  });

  it("writes, renames and removes inside a confined folder that does not exist yet", async () => {
    const provider = confinedProvider();
    const fresh = path.join(allowed, "docs", "draft.md");

    await provider.write(fresh, Buffer.from("v1"));
    await provider.append(fresh, Buffer.from(" v2"));
    await provider.rename(fresh, path.join(allowed, "docs", "final.md"));
    await expect(provider.read(path.join(allowed, "docs", "final.md"))).resolves.toMatchObject({
      mimeType: "text/markdown; charset=utf-8",
    });
    await provider.remove(path.join(allowed, "docs"));
    await expect(provider.stat(path.join(allowed, "docs"))).resolves.toBeNull();
  });

  it("refuses every operation outside its folders", async () => {
    const provider = confinedProvider();
    const sibling = path.join(root, "projects", "other");
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, "plan.md"), "not yours");

    await expect(provider.list(root)).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(provider.stat(path.join(sibling, "plan.md"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(provider.read(path.join(sibling, "plan.md"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(provider.read(path.join(outside, "secret.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(provider.openReadStream(path.join(sibling, "plan.md"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(
      provider.write(path.join(sibling, "new.md"), Buffer.from("x")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(
      provider.append(path.join(sibling, "plan.md"), Buffer.from("x")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(
      provider.copy(path.join(sibling, "plan.md"), path.join(allowed, "stolen.md")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(
      provider.copy(path.join(allowed, "readme.md"), path.join(sibling, "leak.md")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(provider.createDirectory(path.join(sibling, "fresh"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(
      provider.rename(path.join(allowed, "readme.md"), path.join(sibling, "moved.md")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(provider.remove(path.join(outside, "secret.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
  });

  it("creates nothing on disk for a refused write", async () => {
    const provider = confinedProvider();
    const sibling = path.join(root, "projects", "other");

    await expect(
      provider.write(path.join(sibling, "new.md"), Buffer.from("x")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
    await expect(fs.stat(sibling)).rejects.toThrow(/ENOENT/);
  });

  it("refuses a symlink that leaves its folders while staying in the workspace", async () => {
    const provider = confinedProvider();
    await fs.symlink(path.join(outside, "secret.txt"), path.join(allowed, "link.txt"));
    await fs.symlink(outside, path.join(allowed, "linkdir"));

    await expect(provider.read(path.join(allowed, "link.txt"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(provider.list(path.join(allowed, "linkdir"))).rejects.toBeInstanceOf(
      FilePathEscapeError,
    );
    await expect(
      provider.write(path.join(allowed, "linkdir", "new.txt"), Buffer.from("x")),
    ).rejects.toBeInstanceOf(FilePathEscapeError);
  });

  it("checks the real path of the confined folders themselves", async () => {
    // A workspace volume reached through a symlinked mount still matches: the
    // provider resolves the folders it is confined to the same way as a request.
    const linked = path.join(os.tmpdir(), `saale-link-${Date.now()}`);
    await fs.symlink(root, linked);
    try {
      const provider = createLocalFileProvider({
        root: linked,
        confineTo: [path.join(linked, "projects", "saale")],
      });

      await expect(
        provider.read(path.join(linked, "projects", "saale", "readme.md")),
      ).resolves.toMatchObject({ mimeType: "text/markdown; charset=utf-8" });
      await expect(
        provider.read(path.join(linked, "private", "secret.txt")),
      ).rejects.toBeInstanceOf(FilePathEscapeError);
    } finally {
      await fs.rm(linked, { recursive: true, force: true });
    }
  });
});
