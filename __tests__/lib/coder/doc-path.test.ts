import { describe, expect, it } from "vitest";

import { DOC_PARAM, docLinkHref, documentPath } from "@/lib/coder/doc-path";

const ROOT = "/w/user-1";
const DOC = `${ROOT}/projects/one/q3-review.md`;
const CHAT = "/dashboard/coder/p-1/c-1";

describe("documentPath", () => {
  it("joins a relative path onto the root and leaves an absolute one alone", () => {
    expect(documentPath(ROOT, "projects/one/q3-review.md")).toBe(DOC);
    expect(documentPath(ROOT, DOC)).toBe(DOC);
  });
});

describe("docLinkHref", () => {
  it("resolves a plain link against the document's folder", () => {
    const route = docLinkHref(CHAT, DOC, "q2-review.md");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fone%2Fq2-review.md`);
  });

  it("leaves a root-relative link to the browser", () => {
    expect(docLinkHref(CHAT, DOC, "/projects/one/q2-review.md")).toBeNull();
  });

  it("keeps a link that points outside the folder inside the query string", () => {
    const route = docLinkHref(CHAT, DOC, "../data/q2-review.md");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fdata%2Fq2-review.md`);
  });

  it("drops the anchor off a link", () => {
    const route = docLinkHref(CHAT, DOC, "q2-review.md#notes");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fone%2Fq2-review.md`);
  });

  it("refuses a link with nothing in it", () => {
    expect(docLinkHref(CHAT, DOC, "")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "#section")).toBeNull();
  });

  it("leaves external and root-relative links to the browser", () => {
    expect(docLinkHref(CHAT, DOC, "https://example.com/q2.md")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "mailto:review@example.com")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "/dash/q2.md")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "../../up.md")).not.toBeNull();
  });

  it("drops a query string off a link", () => {
    const route = docLinkHref(CHAT, DOC, "q2-review.md?x=1");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fone%2Fq2-review.md`);
  });

  it("decodes percent-escapes in the link", () => {
    const route = docLinkHref(CHAT, DOC, "q2%20review.md");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fone%2Fq2%20review.md`);
  });

  it("refuses a link to a folder", () => {
    expect(docLinkHref(CHAT, DOC, "./folder/")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "./")).toBeNull();
    expect(docLinkHref(CHAT, DOC, "../")).toBeNull();
    expect(docLinkHref(CHAT, DOC, ".")).toBeNull();
  });

  it("decodes a folder name with escapes in the base, not just the link", () => {
    // The document's own path is already decoded by the API; only the link
    // side is decoded.
    const route = docLinkHref(CHAT, `${ROOT}/projects/one/q2%20review.md`, "a%2520b.md");
    expect(route).toBe(`${CHAT}?${DOC_PARAM}=%2Fw%2Fuser-1%2Fprojects%2Fone%2Fa%2520b.md`);
  });
});
