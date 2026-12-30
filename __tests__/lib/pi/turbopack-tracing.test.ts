import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The instrumentation entry pulls these two modules into the build, and
// Turbopack traces any dynamic path.join whose result reaches a filesystem
// call into the whole project. The ignore comments below keep the build
// from copying source files into the standalone server output.
const TRACED_FILES = ["src/lib/pi/legacy-session-dirs.ts", "src/lib/pi/session-transcripts.ts"];

const IGNORE = "/*turbopackIgnore: true*/";

function firstArgAfter(source: string, index: number): string {
  return source.slice(index).replace(/^\s+/, "");
}

describe("turbopack tracing", () => {
  it.each(TRACED_FILES)("%s opts every dynamic path.join out of tracing", async (file) => {
    const source = await readFile(path.join(process.cwd(), file), "utf8");
    const joins: string[] = [];
    for (const match of source.matchAll(/path\.join\(\s*/g)) {
      const first = firstArgAfter(source, match.index + match[0].length);
      // A join rooted at process.cwd() is statically scoped by the tracer.
      if (first.startsWith("process.cwd()")) continue;
      if (!first.startsWith(IGNORE)) {
        joins.push(`path.join at offset ${match.index}`);
      }
    }
    expect(joins).toEqual([]);
  });

  it.each(TRACED_FILES)("%s opts every filesystem call out of tracing", async (file) => {
    const source = await readFile(path.join(process.cwd(), file), "utf8");
    const unannotated: string[] = [];
    for (const match of source.matchAll(
      /(?:\bfs\s*\.\s*[a-zA-Z]+|\bcreate(?:Read|Write)Stream)\s*\(/g,
    )) {
      const first = firstArgAfter(source, match.index + match[0].length);
      if (!first.startsWith(IGNORE)) {
        unannotated.push(`${match[0].trim()} at offset ${match.index}`);
      }
    }
    expect(unannotated).toEqual([]);
  });
});
