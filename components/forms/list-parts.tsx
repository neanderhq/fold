"use client";

import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, SearchX } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ErrorNotice } from "./shared";

/** Which rows are shown, with the way to the others. Nothing while everything fits. */
export function Pager({ page, pageSize, total, noun, onChange }: { page: number; pageSize: number; total: number; noun: string; onChange: (page: number) => void }) {
  if (total <= pageSize && page === 1) return null;
  const last = Math.max(1, Math.ceil(total / pageSize));
  return <nav aria-label={`More ${noun}`} className="fold-pager">
    <span className="tabular-nums">{total ? `${((page - 1) * pageSize + 1).toLocaleString("en-US")}–${Math.min(page * pageSize, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}` : `0 ${noun}`}</span>
    <Button data-action="secondary" variant="outline" size="icon-sm" aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => onChange(Math.min(page - 1, last))}><ChevronLeft aria-hidden="true" /></Button>
    <Button data-action="secondary" variant="outline" size="icon-sm" aria-label="Next page" title="Next page" disabled={page >= last} onClick={() => onChange(page + 1)}><ChevronRight aria-hidden="true" /></Button>
  </nav>;
}

export function EmptyList({ filtered, icon, title, children, action, level = 2 }: { level?: 1 | 2; filtered: boolean; icon: ReactNode; title: string; children: ReactNode; action?: ReactNode }) {
  return <Empty data-empty-state={filtered ? "filtered" : "initial"}>
    <EmptyHeader>
      <EmptyMedia aria-hidden="true">{filtered ? <SearchX /> : icon}</EmptyMedia>
      <EmptyTitle role="heading" aria-level={level} data-empty-title="">{title}</EmptyTitle>
      <EmptyDescription data-empty-description="">{children}</EmptyDescription>
    </EmptyHeader>
    {action && <EmptyContent>{action}</EmptyContent>}
  </Empty>;
}

export function ListProblem({ message, retry }: { message: string; retry: () => void }) {
  return <div className="grid justify-items-start gap-3"><ErrorNotice message={message} /><Button data-action="secondary" variant="outline" onClick={retry}>Try again</Button></div>;
}

/** Asks before something that cannot be taken back. Stays open and says so when it did not work. */
export function Confirm({ open, onOpenChange, title, children, action, destructive = true, run }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode; action: string; destructive?: boolean; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <AlertDialog open={open} onOpenChange={next => { if (!busy) { setError(""); onOpenChange(next); } }}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{children}</AlertDialogDescription></AlertDialogHeader>
      {error && <ErrorNotice message={error} />}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
        <AlertDialogAction variant={destructive ? "destructive" : "default"} disabled={busy} aria-busy={busy} onClick={async event => {
          event.preventDefault();
          setBusy(true); setError("");
          try { await run(); onOpenChange(false); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
        }}>{action}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
