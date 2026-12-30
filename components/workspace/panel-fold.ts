import { useEffect } from "react";

// The editor needs the width, so the side panel folds while it is open and returns afterwards, also after a reload.
// Someone who opens it there keeps it open there.
const memory = { left: "fold-panel-was-open", open: "fold-editor-panel-open" };
const toggle = () => document.querySelector<HTMLButtonElement>('#app-sidebar [data-ui="rail-toggle"]');
const isOpen = () => toggle()?.getAttribute("aria-expanded") === "true";

export function usePanelFold(editing: boolean) {
  useEffect(() => {
    if (!window.matchMedia("(min-width: 901px)").matches) return;
    let own = false;
    const press = () => { own = true; toggle()?.click(); own = false; };
    // The panel first has to show what this device remembers of it.
    const timer = setTimeout(() => {
      try {
        if (editing) {
          if (isOpen() && localStorage.getItem(memory.open) !== "true") { localStorage.setItem(memory.left, "true"); press(); }
        } else {
          if (localStorage.getItem(memory.left) === "true" && !isOpen()) press();
          localStorage.removeItem(memory.left);
        }
      } catch { /* Not remembered. */ }
    });
    const pressed = (event: MouseEvent) => {
      if (own || !editing || !(event.target as Element).closest?.('#app-sidebar [data-ui="rail-toggle"]')) return;
      try { localStorage.setItem(memory.open, String(!isOpen())); } catch { /* Not remembered. */ }
    };
    document.addEventListener("click", pressed, true);
    return () => { clearTimeout(timer); document.removeEventListener("click", pressed, true); };
  }, [editing]);
}
