#!/usr/bin/env node
// jscpd with a budget: `--check` fails once copies grow past .jscpd-budget.json,
// and the default mode writes one worklist per code area for a dedupe pass.
/* eslint-disable no-console */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, ".tmp/dup");
const BUDGET = path.join(ROOT, ".jscpd-budget.json");

// a clone belongs to the first rule that matches either of its two files.
const PACKAGES = [
  { name: "api-chat", match: [/^src\/app\/api\/chat\//, /^src\/lib\/chat\//] },
  { name: "chat-ui", match: [/^src\/components\/chat\//] },
  {
    name: "api-calendar",
    match: [/^src\/app\/api\/calendar\//, /^src\/lib\/calendar\//, /^src\/components\/calendar\//],
  },
  {
    name: "api-coder",
    match: [
      /^src\/app\/api\/coder\//,
      /^src\/app\/api\/terminal\//,
      /^src\/lib\/coder\//,
      /^src\/components\/coder\//,
      /^src\/components\/console\//,
    ],
  },
  {
    name: "api-admin",
    match: [
      /^src\/app\/api\/admin\//,
      /^src\/app\/auth\//,
      /^src\/lib\/auth\.ts$/,
      /^src\/lib\/settings\//,
      /^src\/lib\/providers\//,
      /^src\/components\/admin\//,
      /^src\/components\/providers\//,
    ],
  },
  {
    name: "api-integrations",
    match: [
      /^src\/app\/api\/mcp\//,
      /^src\/app\/api\/email\//,
      /^src\/app\/api\/contacts\//,
      /^src\/app\/api\/push\//,
      /^src\/app\/api\/memories\//,
      /^src\/lib\/mcp\//,
      /^src\/lib\/email\//,
      /^src\/lib\/contacts\//,
      /^src\/lib\/push\//,
      /^src\/lib\/telegram\//,
      /^src\/lib\/integrations\//,
      /^src\/types\//,
    ],
  },
  {
    name: "api-infra",
    match: [
      /^src\/app\/api\/infra\//,
      /^src\/lib\/infra\//,
      /^src\/lib\/files\//,
      /^src\/lib\/sandbox\//,
      /^src\/components\/files\//,
      /^src\/lib\/web\//,
      /^src\/lib\/voice\//,
    ],
  },
  { name: "pi", match: [/^src\/lib\/pi\//, /^src\/lib\/image-render\.ts$/] },
  {
    name: "api-jobs",
    match: [
      /^src\/lib\/jobs\//,
      /^src\/lib\/queue\//,
      /^src\/lib\/tasks\//,
      /^src\/lib\/search\//,
      /^src\/lib\/watchers\//,
      /^src\/components\/jobs\//,
      /^src\/app\/api\//,
    ],
  },
  { name: "frontend", match: [/^src\//] },
];

const rel = (p) => path.relative(ROOT, p);
const packageOf = (clone) => {
  const files = [rel(clone.firstFile.name), rel(clone.secondFile.name)];
  return PACKAGES.find((p) => p.match.some((re) => files.some((f) => re.test(f)))).name;
};

function scan() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const res = spawnSync(
    "pnpm",
    ["exec", "jscpd", "src/", "--reporters", "json", "--output", OUT, "--silent"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const file = path.join(OUT, "jscpd-report.json");
  if (!fs.existsSync(file)) {
    console.error(res.stdout, res.stderr);
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function summarize(clones) {
  const totals = { clones: clones.length, tokens: 0, lines: 0 };
  const byPackage = new Map(PACKAGES.map((p) => [p.name, { clones: 0, tokens: 0 }]));
  for (const clone of clones) {
    totals.tokens += clone.tokens;
    totals.lines += clone.lines;
    const entry = byPackage.get(packageOf(clone));
    entry.clones++;
    entry.tokens += clone.tokens;
  }
  return { totals, byPackage };
}

function check(clones) {
  const budget = JSON.parse(fs.readFileSync(BUDGET, "utf8"));
  const { totals, byPackage } = summarize(clones);
  const over = Object.keys(budget).filter((key) => totals[key] > budget[key]);

  for (const key of Object.keys(budget)) {
    const headroom = budget[key] - totals[key];
    console.log(
      `${key.padEnd(7)} ${String(totals[key]).padStart(6)} / ${String(budget[key]).padStart(6)}  (${headroom >= 0 ? `${headroom} spare` : `${-headroom} over`})`,
    );
  }
  if (!over.length) return;

  console.error(`\nduplication over budget: ${over.join(", ")}`);
  if (totals.tokens > budget.tokens) {
    // the biggest packages are where new copies are most likely to sit.
    const heavy = [...byPackage.entries()].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, 5);
    for (const [name, entry] of heavy) {
      console.error(`  ${name.padEnd(20)} ${entry.clones} clones ${entry.tokens} tokens`);
    }
    console.error(
      "share the helper in src/lib instead of copying it, then run `pnpm run dup:report`.",
    );
  }
  process.exit(1);
}

function snippet(file, start, lines) {
  const all = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
  return all
    .slice(start - 1, start - 1 + Math.min(lines, 12))
    .map((line) => `    ${line}`)
    .join("\n");
}

function writeWorklists(clones) {
  const { totals, byPackage } = summarize(clones);
  const index = [
    "# Duplication work packages",
    "",
    `${totals.clones} clones over ${byPackage.size} packages. Every clone belongs to exactly one package.`,
    "",
    "| package | clones | tokens | worklist |",
    "| --- | --- | --- | --- |",
  ];

  for (const [name, stats] of byPackage) {
    const list = clones
      .filter((clone) => packageOf(clone) === name)
      .sort((a, b) => b.tokens - a.tokens);
    if (!list.length) continue;
    index.push(`| ${name} | ${list.length} | ${stats.tokens} | ${name}.md |`);

    const body = [
      `# ${name} — ${list.length} clones, ${stats.tokens} tokens`,
      "",
      "Each entry is one jscpd clone: both locations, then the first copy.",
      "",
    ];
    for (const [i, clone] of list.entries()) {
      body.push(
        `## ${i + 1}. ${clone.kind === "exact" ? "exact" : `similar ${clone.similarity?.toFixed(2)}`} · ${clone.tokens} tokens · ${clone.lines} lines`,
        "",
        `- ${rel(clone.firstFile.name)}:${clone.firstFile.start}-${clone.firstFile.end}`,
        `- ${rel(clone.secondFile.name)}:${clone.secondFile.start}-${clone.secondFile.end}`,
        "",
        "```ts",
        snippet(rel(clone.firstFile.name), clone.firstFile.start, clone.lines),
        "```",
        "",
      );
    }
    fs.writeFileSync(path.join(OUT, `${name}.md`), body.join("\n"));
  }

  index.push("");
  fs.writeFileSync(path.join(OUT, "index.md"), index.join("\n"));
  console.log(
    `clones: ${totals.clones}  duplicated: ${totals.lines} lines / ${totals.tokens} tokens`,
  );
  for (const [name, stats] of byPackage)
    console.log(
      `  ${name.padEnd(20)} ${String(stats.clones).padStart(4)} clones ${String(stats.tokens).padStart(6)} tokens`,
    );
  console.log(`worklists in ${path.relative(ROOT, OUT)}/ (<package>.md, index.md)`);
}

const report = scan();
if (process.argv.includes("--check")) check(report.duplicates);
else writeWorklists(report.duplicates);
