"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

/**
 * useState that is kept for this browser tab, so leaving a page and coming back
 * shows it the way it was. Cleared when the tab is closed. The saved value is
 * read after the first render (the server can't see it), and `check` throws
 * away anything that doesn't fit any more.
 */
export function usePageState<T>(key: string, initial: T, check?: (v: unknown) => v is T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(initial);
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    loaded.current = null;
    try {
      const raw = sessionStorage.getItem(`tams:page:${key}`);
      if (raw !== null && raw.length < 20000) {
        const v: unknown = JSON.parse(raw);
        if (check ? check(v) : typeof v === typeof initial) setValue(v as T);
      }
    } catch {
      // storage blocked or broken: keep the default
    }
    loaded.current = key;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (loaded.current !== key) return;
    try {
      sessionStorage.setItem(`tams:page:${key}`, JSON.stringify(value));
    } catch {
      // full or blocked: just not kept
    }
  }, [key, value]);

  return [value, setValue];
}

/** `check` helpers */
export const oneOf =
  <T extends string>(...list: T[]) =>
  (v: unknown): v is T =>
    typeof v === "string" && (list as string[]).includes(v);
export const isText = (max = 100) => (v: unknown): v is string => typeof v === "string" && v.length <= max;
export const isTextOrNull = (max = 100) => (v: unknown): v is string | null => v === null || (typeof v === "string" && v.length <= max);
