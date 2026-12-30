"use client"

import { useRef, useState, type ReactNode } from "react"
import { X } from "lucide-react"

// What can be done with the selected rows, floating over the lower end of the page.
// Render it once inside data-app-content and always: it slides in with the first row and out with the last.
// Pass only rows people can see now, so an action never reaches one a filter has hidden.
export function SelectionBar({ count, clear, children }: { count: number; clear: () => void; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  // The last number stays readable while the bar slides away.
  const [last, setLast] = useState(count)
  if (count > 0 && count !== last) setLast(count)
  const close = () => {
    // The bar leaves, so focus goes back to the box that selects every row.
    bar.current?.closest("[data-app-content]")?.querySelector<HTMLElement>("[data-select-all]")?.focus({ preventScroll: true })
    clear()
  }
  return (
    <div ref={bar} data-selection-bar="" data-state={count > 0 ? "open" : "closed"} role="region" aria-label="Selected rows" inert={count === 0}>
      <span role="status" data-selection-count="">{count > 0 ? count : last} selected</span>
      <div data-selection-actions="">{children}</div>
      <button type="button" data-selection-clear="" aria-label="Clear selection" title="Clear selection" onClick={close}><X aria-hidden="true" /></button>
    </div>
  )
}

/** One action of the bar. On a phone only the icon shows, so the name is spoken either way. */
export function SelectionAction({ icon, label, destructive, busy, onClick }: {
  icon: ReactNode; label: string; destructive?: boolean; busy?: boolean; onClick: () => void
}) {
  return (
    <button type="button" data-destructive={destructive || undefined} aria-label={label} aria-busy={busy || undefined} disabled={busy} onClick={onClick}>
      {icon}<span>{label}</span>
    </button>
  )
}
