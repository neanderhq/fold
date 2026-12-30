"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Columns3, Download, Inbox, ListFilter, Trash2 } from "lucide-react";
import { api, messageOf } from "@/lib/api-client";
import { dayAt, deviceZone, exactDate, plural, shortDate } from "@/lib/dates";
import { useWorkspace } from "@/components/workspace/shell";
import { answerWords, isChoice, type Answer } from "@/lib/form-schema";
import type { ResponseColumn, ResponsePage, SavedResponse } from "@/lib/form-types";
import { dropKept, patchKept, useApi } from "@/lib/use-api";
import { MultiSelect } from "@/components/house/multi-select";
import { SelectionAction, SelectionBar } from "@/components/house/selection-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/workspace/toast";
import { DateFilter } from "./date-filter";
import { useForm } from "./form-context";
import { Confirm, EmptyList, ListProblem, Pager } from "./list-parts";
import { Rating, ResponseDrawer } from "./response-drawer";
import { downloadResponses } from "./response-export";
import { ResponseSummary } from "./response-summary";
import { ErrorNotice } from "./shared";

/** Who answered, as far as the form asks for it: a name, else an address, else the first short answer. */
export function personColumn(columns: ResponseColumn[]) {
  return columns.find(column => column.type === "short_text" && /\bname\b/i.test(column.label))
    ?? columns.find(column => column.type === "email") ?? columns.find(column => column.type === "short_text") ?? null;
}

const filterNames = ["days", "from", "to", "choice"];

export function Responses() {
  const { id, form, title, zone: drawn } = useForm();
  const { workspace } = useWorkspace();
  // Nothing here is drawn on the server, so the first request can already use the right days.
  const zone = typeof window === "undefined" ? drawn : workspace.timeZone ?? deviceZone();
  const params = useSearchParams();
  const view = params.get("view") === "summary" ? "summary" : "responses";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1") || 1);
  const days = params.get("days") ?? (params.get("from") || params.get("to") ? "own" : "");
  const from = params.get("from") ?? "", to = params.get("to") ?? "", choices = params.getAll("choice"), open = params.get("response");
  const [search, setSearch] = useState("");
  const words = useDeferredValue(search.trim());
  const [picked, setPicked] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState<SavedResponse[]>([]);
  const [hidden, setHidden] = useHiddenColumns(id);
  const jump = useRef<"first" | "last" | null>(null);

  const filters = new URLSearchParams({ tz: zone });
  if (words) filters.set("q", words);
  if (days === "7" || days === "30") filters.set("from", dayAt(zone, 1 - Number(days)));
  if (days === "own") { if (from) filters.set("from", from); if (to) filters.set("to", to); }
  choices.forEach(choice => filters.append("choice", choice));
  const { data, waiting, error, refresh } = useApi<ResponsePage>(`/api/forms/${id}/responses?columns=1&page=${page}&${filters}`, id);

  /** The address holds everything but the search words, which can be somebody's name. */
  function go(change: (next: URLSearchParams) => void, step = false) {
    const next = new URLSearchParams(window.location.search);
    change(next);
    window.history[step ? "pushState" : "replaceState"](null, "", `${window.location.pathname}${next.size ? `?${next}` : ""}`);
  }
  const filter = (change: (next: URLSearchParams) => void) => go(next => { change(next); next.delete("page"); });
  const setOne = (name: string, value: string) => filter(next => { if (value) next.set(name, value); else next.delete(name); });
  const show = (response: string | null) => go(next => { if (response) next.set("response", response); else next.delete("response"); }, Boolean(response) && !open);
  function clear() { setSearch(""); filter(next => filterNames.forEach(name => next.delete(name))); }

  const rows = data?.records ?? [], columns = data?.columns ?? [];
  const fresh = data?.page === page;
  useEffect(() => {
    if (!fresh || !jump.current || !rows.length) return;
    show((jump.current === "first" ? rows[0] : rows.at(-1)!).id);
    jump.current = null;
  }, [fresh, rows]);
  useEffect(() => { if (fresh && page > 1 && !rows.length) go(next => next.set("page", String(Math.max(1, Math.ceil(data!.total / data!.pageSize))))); }, [fresh, rows, page]);
  const person = useMemo(() => personColumn(columns), [columns]);
  const others = columns.filter(column => column !== person), shown = others.filter(column => !hidden.includes(column.id));
  const choiceColumns = columns.filter(column => isChoice(column.type));
  const chosen = rows.filter(row => picked.includes(row.id));
  const total = data?.total ?? 0, all = data?.all ?? 0;
  const filtered = Boolean(words || days || choices.length);
  const nameOf = (response: SavedResponse) => (person && answerWords(response.answers[person.id])) || "No name";
  const index = rows.findIndex(row => row.id === open);
  const pages = data ? Math.ceil(total / data.pageSize) : 1;
  const turn = (to: number, side: "first" | "last") => { jump.current = side; go(next => next.set("page", String(to))); };

  async function remove(list: SavedResponse[]) {
    await api(`/api/forms/${id}/responses`, "DELETE", { ids: list.map(row => row.id) });
    const gone = new Set(list.map(row => row.id));
    if (open && gone.has(open)) show(null);
    setPicked(now => now.filter(row => !gone.has(row)));
    patchKept(`/api/forms/${id}/responses?`, (kept: ResponsePage) => ({ ...kept, records: kept.records.filter(row => !gone.has(row.id)) }));
    dropKept(`/api/forms/${id}/summary`); dropKept("/api/forms?");
    await refresh();
    toast(`${plural(list.length, "response")} deleted.`);
  }
  async function exportThese(params: URLSearchParams) {
    try { await downloadResponses(id, title, params); }
    catch (cause) { toast(messageOf(cause)); }
  }

  return <>
    <div data-page-heading="" className="fold-page-head">
      <div><h1>Responses</h1><p>Everything people sent with this form.</p></div>
      <Button data-action="secondary" variant="outline" disabled={!all} onClick={() => setExporting(true)}><Download aria-hidden="true" />Export CSV</Button>
    </div>
    <Tabs value={view} onValueChange={value => go(next => { if (value === "summary") next.set("view", value); else next.delete("view"); })} className="gap-4">
      <div data-list-tools="" className="fold-response-tools">
        <TabsList aria-label="View"><TabsTrigger value="responses">Responses</TabsTrigger><TabsTrigger value="summary">Summary</TabsTrigger></TabsList>
        <Select value={days || "any"} onValueChange={value => filter(next => { filterNames.slice(0, 3).forEach(name => next.delete(name)); if (value !== "any") next.set("days", value); })}>
          <SelectTrigger aria-label="Time" className="md:w-40"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="any">Any time</SelectItem><SelectItem value="7">Last 7 days</SelectItem><SelectItem value="30">Last 30 days</SelectItem><SelectItem value="own">Choose dates</SelectItem></SelectContent>
        </Select>
        {days === "own" && <><DateFilter label="From" value={from} max={to} onChange={value => setOne("from", value)} /><DateFilter label="To" value={to} min={from} onChange={value => setOne("to", value)} /></>}
        {choiceColumns.length > 0 && <Popover>
          <PopoverTrigger asChild><Button data-action="secondary" variant="outline"><ListFilter aria-hidden="true" />Filters{choices.length > 0 && <span className="fold-count">{choices.length}</span>}</Button></PopoverTrigger>
          <PopoverContent align="start" collisionPadding={12} className="fold-filter-panel">
            {choiceColumns.map(column => {
              const value = choices.filter(choice => choice.startsWith(`${column.id}:`)).map(choice => choice.slice(37));
              return <div key={column.id} className="grid gap-1.5"><span className="text-sm font-medium break-words">{column.label}</span>
                <MultiSelect label={column.label} all="All answers" many="answers" options={column.options.map(option => ({ value: option, label: option }))} value={value} className="w-full"
                  onChange={options => filter(next => { next.delete("choice"); [...choices.filter(choice => !choice.startsWith(`${column.id}:`)), ...options.map(option => `${column.id}:${option}`)].forEach(choice => next.append("choice", choice)); })} /></div>;
            })}
          </PopoverContent>
        </Popover>}
        {view === "responses" && others.length > 0 && <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild><Button data-action="secondary" variant="outline"><Columns3 aria-hidden="true" />Columns</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="fold-column-menu">{others.map(column => <DropdownMenuCheckboxItem key={column.id} checked={!hidden.includes(column.id)} onSelect={event => event.preventDefault()} onCheckedChange={on => setHidden(on ? hidden.filter(item => item !== column.id) : [...hidden, column.id])}><span className="truncate">{column.label}</span></DropdownMenuCheckboxItem>)}</DropdownMenuContent>
        </DropdownMenu>}
        <label data-list-search=""><span className="sr-only">Search answers</span><Input type="search" placeholder="Search answers" maxLength={200} value={search} onChange={event => { setSearch(event.target.value); if (page > 1) filter(() => {}); }} /></label>
      </div>
      <TabsContent value="summary">{view === "summary" && <ResponseSummary id={id} query={filters.toString()} filtered={filtered} clear={clear} />}</TabsContent>
      <TabsContent value="responses" className="grid min-w-0 gap-4">
        <span role="status" className="sr-only">{waiting ? "Loading responses…" : filtered ? `${plural(total, "response")} found` : ""}</span>
        {error ? <ListProblem message={error.message} retry={() => void refresh()} /> :
          <div data-table-frame="" role="region" tabIndex={0} aria-label="Responses" aria-busy={waiting} className="fold-answer-table overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead className="w-10"><Checkbox data-record-check="" data-select-all="" aria-label="Select all responses on this page" disabled={!rows.length} checked={chosen.length > 0 && (chosen.length === rows.length || "indeterminate")} onCheckedChange={on => setPicked(on === true ? rows.map(row => row.id) : [])} /></TableHead>
                <TableHead data-list-count="" className="min-w-44 whitespace-nowrap tabular-nums">{!data ? "Responses" : chosen.length ? `${chosen.length} of ${rows.length} selected` : filtered ? `${total.toLocaleString("en-US")} of ${plural(all, "response")}` : plural(total, "response")}</TableHead>
                {shown.map(column => <TableHead key={column.id} title={column.label}><span className="fold-column-name">{column.label}</span></TableHead>)}
                <TableHead>Sent</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {!data && [0, 1, 2, 3].map(row => <TableRow key={row} aria-hidden="true">{[4, 32, 40, 40, 24].map((width, cell) => <TableCell key={cell}><Skeleton data-loader="shimmer" className="h-5" style={{ width: width * 4 }} /></TableCell>)}</TableRow>)}
                {rows.map(row => <TableRow key={row.id} data-press-row="" data-state={picked.includes(row.id) ? "selected" : undefined} onClick={event => { if (!(event.target as Element).closest("a, button, label") && !window.getSelection()?.toString()) show(row.id); }}>
                  <TableCell><label className="grid size-4 place-items-center"><Checkbox data-record-check="" aria-label={`Select ${nameOf(row)}`} checked={picked.includes(row.id)} onCheckedChange={on => setPicked(now => on === true ? [...now, row.id] : now.filter(item => item !== row.id))} /></label></TableCell>
                  <TableCell><button type="button" className="fold-row-open" title={nameOf(row)} onClick={() => show(row.id)}>{person ? nameOf(row) : "Open response"}</button></TableCell>
                  {shown.map(column => <TableCell key={column.id}><CellAnswer column={column} value={row.answers[column.id]} /></TableCell>)}
                  <TableCell className="whitespace-nowrap"><time dateTime={row.createdAt} title={exactDate(row.createdAt, zone)}>{shortDate(row.createdAt, zone)}</time></TableCell>
                </TableRow>)}
              </TableBody>
            </Table>
            {data && !rows.length && (all
              ? <EmptyList filtered icon={null} title="No matching responses" action={<Button data-action="secondary" variant="outline" onClick={clear}>Clear filters</Button>}>Try another word or clear the filters.</EmptyList>
              : <EmptyList filtered={false} icon={<Inbox />} title="No responses yet" action={form?.isPublished ? <Button data-action="secondary" variant="outline" onClick={() => void navigator.clipboard.writeText(`${location.origin}/f/${id}`).then(() => toast("Link copied."), () => toast("The link could not be copied. Use Share on the Edit tab."))}>Copy the form’s link</Button> : undefined}>{form?.isPublished ? "Send people the link. Their answers appear here." : "Publish the form and share its link. Answers appear here."}</EmptyList>)}
          </div>}
        {data && <Pager page={page} pageSize={data.pageSize} total={total} noun="responses" onChange={number => { setPicked([]); go(next => { if (number > 1) next.set("page", String(number)); else next.delete("page"); }); }} />}
      </TabsContent>
    </Tabs>
    <SelectionBar count={view === "responses" ? chosen.length : 0} clear={() => setPicked([])}>
      <SelectionAction icon={<Download aria-hidden="true" />} label="Export" onClick={() => void exportThese(new URLSearchParams({ tz: zone, ids: chosen.map(row => row.id).join(",") }))} />
      <SelectionAction icon={<Trash2 aria-hidden="true" />} label="Delete" destructive onClick={() => setDeleting(chosen)} />
    </SelectionBar>
    {open && <ResponseDrawer formId={id} id={open} known={rows[index]} zone={zone} titleOf={nameOf} close={() => show(null)} onDelete={row => setDeleting([row])}
      previous={index > 0 ? () => show(rows[index - 1].id) : index === 0 && page > 1 ? () => turn(page - 1, "last") : undefined}
      next={index >= 0 && index < rows.length - 1 ? () => show(rows[index + 1].id) : index >= 0 && page < pages ? () => turn(page + 1, "first") : undefined} />}
    <ExportDialog open={exporting} close={() => setExporting(false)} all={all} matching={filtered ? total : null} run={only => downloadResponses(id, title, only ? filters : new URLSearchParams({ tz: zone }))} />
    <Confirm open={deleting.length > 0} onOpenChange={() => setDeleting([])} title={deleting.length === 1 ? person ? `Delete the response from ${nameOf(deleting[0])}?` : "Delete this response?" : `Delete ${deleting.length} responses?`} action="Delete" run={() => remove(deleting)}>
      {deleting.length === 1 ? "All its answers are deleted for good. This can’t be undone." : "All their answers are deleted for good. This can’t be undone."}
    </Confirm>
  </>;
}

function CellAnswer({ column, value }: { column: ResponseColumn; value: Answer | undefined }) {
  const text = answerWords(value);
  if (!text) return <span className="text-muted-foreground">—</span>;
  if (column.type === "rating") return <Rating value={text} max={column.max ?? 5} />;
  return <div className="max-w-64 truncate" title={text}>{text}</div>;
}

function ExportDialog({ open, close, all, matching, run }: { open: boolean; close: () => void; all: number; matching: number | null; run: (only: boolean) => Promise<void> }) {
  const [only, setOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choice = Boolean(matching && matching !== all);
  return <Dialog open={open} onOpenChange={next => { if (!next && !busy) { setError(""); close(); } }}><DialogContent>
    <DialogHeader><DialogTitle>Export responses</DialogTitle><DialogDescription>One file for Excel, Numbers or Google Sheets, with a column for each question.</DialogDescription></DialogHeader>
    {choice && <RadioGroup aria-label="Which responses" value={only ? "these" : "all"} onValueChange={value => setOnly(value === "these")} disabled={busy}>
      <Label className="fold-radio-row"><RadioGroupItem value="these" />Only these {matching!.toLocaleString("en-US")}, as filtered now</Label>
      <Label className="fold-radio-row"><RadioGroupItem value="all" />All {plural(all, "response")}</Label>
    </RadioGroup>}
    {error && <ErrorNotice message={error} />}
    <DialogFooter><Button data-action="secondary" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
      <Button data-action="primary" disabled={busy} aria-busy={busy} onClick={async () => {
        setBusy(true); setError("");
        try { await run(choice && only); close(); } catch (cause) { setError(messageOf(cause)); } finally { setBusy(false); }
      }}><Download aria-hidden="true" />{busy ? "Preparing…" : `Export ${(choice && only ? matching! : all).toLocaleString("en-US")}`}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function useHiddenColumns(id: string) {
  const key = `fold-columns:${id}`;
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => { try { const saved = JSON.parse(localStorage.getItem(key) ?? "[]"); if (Array.isArray(saved)) setHidden(saved); } catch { /* All columns show. */ } }, [key]);
  return [hidden, (next: string[]) => { setHidden(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Not remembered. */ } }] as const;
}
