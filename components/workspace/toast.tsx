"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";

type Toast = { id: number; message: string; action?: { label: string; run: () => void } };
let current: Toast | null = null, next = 0;
const listeners = new Set<() => void>();
const show = (toast: Toast | null) => { current = toast; listeners.forEach(listener => listener()); };

/** One short line at the foot of the page, with an optional way to undo. */
export const toast = (message: string, action?: Toast["action"]) => show({ id: ++next, message, action });

export function Toaster() {
  const item = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!item || held) return;
    const timer = setTimeout(() => show(null), item.action ? 12_000 : 5_000);
    return () => clearTimeout(timer);
  }, [item, held]);
  return <div className="fold-toaster" role="status" aria-live="polite" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    {item && <div key={item.id} className="fold-toast" data-content-enter="">
      <span>{item.message}</span>
      {item.action && <button type="button" onClick={() => { item.action!.run(); setHeld(false); show(null); }}>{item.action.label}</button>}
      <button type="button" aria-label="Dismiss" onClick={() => { setHeld(false); show(null); }}><X aria-hidden="true" /></button>
    </div>}
  </div>;
}
