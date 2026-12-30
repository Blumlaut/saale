"use client";

import "katex/dist/katex.min.css";
import { useEffect, useSyncExternalStore } from "react";
import type { PluggableList } from "unified";

import { addListener } from "@/lib/listener-set";

/**
 * KaTeX typesets formulas in the browser, so a message pays for it only when it
 * holds one: the plugins arrive on the first `$`, and every message after that
 * gets them straight away.
 */
export interface MathPlugins {
  remark: PluggableList;
  rehype: PluggableList;
}

let loaded: MathPlugins | null = null;
let loading: Promise<MathPlugins | null> | null = null;
const listeners = new Set<() => void>();

function loadMathPlugins(): Promise<MathPlugins | null> {
  loading ??= Promise.all([import("remark-math"), import("rehype-katex")])
    .then(([remarkMath, rehypeKatex]) => {
      loaded = {
        remark: [[remarkMath.default, { singleDollarTextMath: true }]],
        // A formula that does not parse stays legible, in the theme's error colour.
        rehype: [
          [
            rehypeKatex.default,
            { throwOnError: false, strict: false, errorColor: "var(--destructive)" },
          ],
        ],
      };
      for (const listener of listeners) listener();
      return loaded;
    })
    .catch((error: unknown) => {
      console.error("Failed to load the math renderer:", error);
      // A chunk that failed to arrive is worth asking for again.
      loading = null;
      return null;
    });
  return loading;
}

/** Whether a message holds any math at all. */
export function hasMath(content: string): boolean {
  return content.includes("$");
}

const subscribe = (listener: () => void): (() => void) => addListener(listeners, listener);

const currentPlugins = (): MathPlugins | null => loaded;

export function useMathPlugins(content: string): MathPlugins | null {
  // Every message reads the same module state, so one load typesets them all.
  const plugins = useSyncExternalStore(subscribe, currentPlugins, currentPlugins);
  const wanted = hasMath(content);

  useEffect(() => {
    if (wanted && !plugins) void loadMathPlugins();
  }, [wanted, plugins]);

  return plugins;
}
