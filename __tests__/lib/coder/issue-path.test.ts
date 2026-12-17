import { describe, expect, it } from "vitest";
import {
  isThreadKind,
  parseThreadNumber,
  parseThreadParam,
  threadParam,
  threadQuery,
} from "@/lib/coder/issue-path";

/** The query value a code project's page keeps its open GitHub thread in. */
describe("thread params", () => {
  it("round-trips an issue and a pull request", () => {
    expect(threadParam("issue", 12)).toBe("issue-12");
    expect(threadParam("pr", 7)).toBe("pr-7");
    expect(parseThreadParam("issue-12")).toEqual({ kind: "issue", number: 12 });
    expect(parseThreadParam("pr-7")).toEqual({ kind: "pr", number: 7 });
  });

  it("rejects anything that is not a thread", () => {
    expect(parseThreadParam(null)).toBeNull();
    expect(parseThreadParam("issue-0")).toBeNull();
    expect(parseThreadParam("issue-12x")).toBeNull();
    expect(parseThreadParam("commit-12")).toBeNull();
    expect(parseThreadParam("issue--1")).toBeNull();
    expect(parseThreadParam("issue-99999999999999999999")).toBeNull();
  });

  it("reads a positive safe thread number", () => {
    expect(parseThreadNumber("12")).toBe(12);
    expect(parseThreadNumber("0")).toBeNull();
    expect(parseThreadNumber("-1")).toBeNull();
    expect(parseThreadNumber("1.5")).toBeNull();
    expect(parseThreadNumber("12x")).toBeNull();
    expect(parseThreadNumber("1e3")).toBeNull();
    expect(parseThreadNumber("012")).toBeNull();
    expect(parseThreadNumber("99999999999999999999")).toBeNull();
  });

  it("builds the query string the page pushes", () => {
    expect(threadQuery("issue", 12)).toBe("?thread=issue-12");
  });

  it("knows the two kinds", () => {
    expect(isThreadKind("issue")).toBe(true);
    expect(isThreadKind("pr")).toBe(true);
    expect(isThreadKind("pull")).toBe(false);
    expect(isThreadKind(null)).toBe(false);
  });
});
