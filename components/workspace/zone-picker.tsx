"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const plain = (text: string) => text.toLowerCase().replace(/[_/\s]+/g, " ").trim();
const spoken = (zone: string) => zone.replaceAll("_", " ");
function offsetOf(zone: string) {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date()).find(part => part.type === "timeZoneName")?.value ?? ""; } catch { return ""; }
}
function allZones() {
  const names = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return names.includes("UTC") ? names : ["UTC", ...names];
}

/** One time zone from the full list, found by typing a city or a region. */
export function ZonePicker({ id, label, value, empty, busy, describedBy, onChange }: {
  id: string; label: string; value: string | null; /** The words for "none chosen", which is a choice too. */ empty: string; busy?: boolean; describedBy?: string; onChange: (zone: string | null) => void;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null), listId = useId();
  const zones = useMemo(() => open ? allZones().map(zone => ({ zone: zone as string | null, words: plain(zone), offset: offsetOf(zone) })) : [], [open]);
  const wanted = plain(query);
  const found = [...(wanted ? [] : [{ zone: null, words: "", offset: "" }]), ...zones.filter(item => wanted.split(" ").every(word => item.words.includes(word) || item.offset.toLowerCase().includes(word)))];
  const shown = value ? spoken(value) : empty;
  function choose(zone: string | null) { setOpen(false); if (zone !== value) onChange(zone); }
  function move(next: number) {
    const index = Math.max(0, Math.min(found.length - 1, next));
    setAt(index);
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }
  function keys(event: KeyboardEvent) {
    if (event.key === "ArrowDown") { event.preventDefault(); move(at + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(at - 1); }
    else if (event.key === "Enter") { event.preventDefault(); if (found[at]) choose(found[at].zone); }
  }
  return <Popover open={open} onOpenChange={next => { if (busy) return; setOpen(next); if (next) { setQuery(""); setAt(0); } }}>
    <PopoverTrigger asChild>
      <button id={id} type="button" data-slot="select-trigger" data-zone-picker="" aria-label={`${label}: ${shown}`} aria-describedby={describedBy} aria-disabled={busy || undefined}><span>{shown}</span><ChevronDown aria-hidden="true" /></button>
    </PopoverTrigger>
    <PopoverContent data-zone-list="" data-motion="popup" align="end" collisionPadding={16} aria-label={label}>
      <input autoFocus value={query} placeholder="Search a city or region" aria-label="Search time zones" role="combobox" aria-expanded="true" aria-controls={listId}
        aria-activedescendant={found[at] ? `${listId}-${at}` : undefined} autoComplete="off" spellCheck={false} onChange={event => { setQuery(event.target.value); setAt(0); }} onKeyDown={keys} />
      <div ref={list} id={listId} role="listbox" aria-label={label}>
        {found.map((item, index) => <div key={item.zone ?? "none"} id={`${listId}-${index}`} role="option" aria-selected={item.zone === value} data-active={index === at || undefined} onPointerMove={() => setAt(index)} onClick={() => choose(item.zone)}>
          <span>{item.zone ? spoken(item.zone) : empty}</span><small>{item.offset}</small>{item.zone === value && <Check aria-hidden="true" />}
        </div>)}
      </div>
      {!found.length && <p role="status">No time zone matches “{query}”. Try a bigger city nearby.</p>}
    </PopoverContent>
  </Popover>;
}
