import { remarkPass } from "./markdown-ast";

/* ------------------------------------------------------------------ */
/*  Math                                                              */
/* ------------------------------------------------------------------ */

/** The classes remark-math puts on a formula, and rehype-katex reads. */
const MATH_LANGUAGE = "language-math";
const MATH_DISPLAY = "math-display";

/** LaTeX syntax, which prose about money does not carry. */
const MATH_SYNTAX = /[\\^_={}]/;
/** Bare amounts, e.g. what `$42$` parses to. */
const BARE_NUMBER = /^\s*[\d$.,]+\s*[-–—]?\s*$/;
/** A word of two letters or more. */
const WORD = /[a-z]{2,}/;

/**
 * Money turns into math as soon as a second dollar arrives: `costs $5 and $10`
 * typesets "5 and ". An amount, or an amount followed by a word, goes back to
 * the text it was written as.
 */
export const moneyIsProse = remarkPass((node) => {
  if (node.type !== "inlineMath") return;
  const formula = node.value ?? "";
  if (MATH_SYNTAX.test(formula)) return;

  const prose = BARE_NUMBER.test(formula) || (/^\s*\d/.test(formula) && WORD.test(formula));
  if (!prose) return;

  node.type = "text";
  node.value = `$${formula}$`;
  delete node.data;
});

/**
 * A paragraph that holds one formula and nothing else is a display equation,
 * which is what `$$...$$` on a line is meant to draw.
 */
export const loneFormulaIsDisplay = remarkPass((node) => {
  if (node.type !== "paragraph" || node.children?.length !== 1) return;
  const formula = node.children[0];
  if (formula?.type !== "inlineMath") return;

  formula.data = {
    ...formula.data,
    hProperties: { className: [MATH_LANGUAGE, MATH_DISPLAY] },
  };
});
