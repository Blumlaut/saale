/**
 * Fails when a worker or sandbox bundle imports a module Node cannot load.
 *
 * Both bundles keep packages external, so a specifier written for Next's bundler
 * (extensionless `next/server`) lands in the output verbatim and Node ESM dies
 * on the first import, inside the deployed image. This builds the bundles and
 * resolves every external specifier the way Node does at startup.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

const BUNDLES = [
  { script: "build:worker", meta: "dist/worker.mjs.meta.json" },
  { script: "build:sandbox", meta: "dist/sandbox.mjs.meta.json" },
];

/** Source files of the bundle that import a specifier. */
function importersIn(meta, specifier) {
  const importers = [];
  for (const [file, input] of Object.entries(meta.inputs)) {
    if ((input.imports ?? []).some((imp) => imp.path === specifier)) importers.push(file);
  }
  return importers;
}

const failures = [];
let checked = 0;

for (const { script, meta: metaPath } of BUNDLES) {
  execFileSync("pnpm", ["run", script], { cwd: root, stdio: "inherit" });
  const meta = JSON.parse(fs.readFileSync(path.join(root, metaPath), "utf8"));

  const specifiers = new Set();
  for (const output of Object.values(meta.outputs)) {
    for (const imp of output.imports ?? []) {
      if (imp.external) specifiers.add(imp.path);
    }
  }

  for (const specifier of specifiers) {
    const bare = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
    if (builtinModules.includes(bare) || builtinModules.includes(bare.split("/")[0])) continue;
    checked++;

    let resolved;
    try {
      resolved = import.meta.resolve(specifier);
    } catch (err) {
      failures.push({ specifier, meta, reason: err.message.split("\n")[0] });
      continue;
    }
    if (resolved.startsWith("node:")) continue;

    let isFile = false;
    try {
      isFile = fs.statSync(fileURLToPath(resolved)).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      failures.push({
        specifier,
        meta,
        reason: `resolves to ${fileURLToPath(resolved)}, which does not exist`,
      });
    }
  }
}

if (failures.length === 0) {
  process.stdout.write(`All ${checked} external imports in the bundles resolve under Node.\n`);
  process.exit(0);
}

for (const { specifier, meta, reason } of failures) {
  const importers = importersIn(meta, specifier);
  console.error(`${specifier}: ${reason}`);
  console.error(`  imported by ${importers.join(", ")}`);
}
process.exit(1);
