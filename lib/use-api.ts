"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError, signedInEvent } from "./api-client";

// What was loaded before shows at once and is refreshed behind it. A full page load, which every sign-out is, empties it.
const kept = new Map<string, unknown>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function patchKept(prefix: string, update: (value: any) => unknown) {
  for (const [path, value] of kept) if (path.startsWith(prefix)) kept.set(path, update(value));
  changed();
}
export function dropKept(prefix: string) {
  for (const path of [...kept.keys()]) if (path.startsWith(prefix)) kept.delete(path);
  changed();
}
export async function preload(path: string) {
  if (kept.has(path)) return;
  try { kept.set(path, await api(path)); changed(); } catch { /* The page itself shows what is wrong. */ }
}

/** `stay` keeps the last rows on the screen while a filter of the same list loads. */
export function useApi<T>(path: string, stay = "") {
  const data = useSyncExternalStore(subscribe, () => kept.get(path) as T | undefined, () => undefined);
  const [state, setState] = useState<{ path: string; error?: ApiError | Error; loading: boolean }>({ path, loading: true });
  const last = useRef<{ stay: string; data?: T }>({ stay });
  if (last.current.stay !== stay) last.current = { stay };
  if (data) last.current.data = data;
  const newest = useRef(0);
  const refresh = useCallback(async () => {
    const run = ++newest.current;
    setState({ path, loading: true });
    try {
      const result = await api<T>(path);
      kept.set(path, result);
      if (run === newest.current) setState({ path, loading: false });
      changed();
    } catch (cause) { if (run === newest.current) setState({ path, loading: false, error: cause as Error }); }
  }, [path]);
  useEffect(() => {
    void refresh();
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener(signedInEvent, back);
    document.addEventListener("visibilitychange", back);
    return () => { newest.current++; window.removeEventListener(signedInEvent, back); document.removeEventListener("visibilitychange", back); };
  }, [refresh]);
  const error = state.path === path ? state.error : undefined;
  return { data: data ?? (stay ? last.current.data : undefined), waiting: data === undefined && !error, error: data === undefined ? error : undefined, refresh };
}
