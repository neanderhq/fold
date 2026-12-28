"use client";

import { useEffect, useId, useRef, useState } from "react";
import { DateFilter } from "./date-filter";
import { api } from "@/lib/api-client";
import { answerText, blocksOf, isBlockVisible, isContent } from "@/lib/form-schema";
import type { SavedResponse } from "@/lib/form-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNotice, FormNav, Loading, OwnerShell } from "./shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ResponseSummary } from "./response-summary";
import { ResponseRow } from "./response-row";

type ResponsePage = { records: SavedResponse[]; total: number; page: number; pageSize: number };
type CsvExport = { query: string; path: string; part: number };

export function Responses({ id, initialResponseId }: { id: string; initialResponseId?: string }) {
  const exportHelpId = useId();
  const [result, setResult] = useState<ResponsePage>({ records: [], total: 0, page: 1, pageSize: 20 });
  const [selected, setSelected] = useState<SavedResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [query, setQuery] = useState("page=1");
  const [unfilteredTotal, setUnfilteredTotal] = useState<number | null>(null);
  const [view, setView] = useState("responses");
  const [exporting, setExporting] = useState(false);
  const [readableHeadings, setReadableHeadings] = useState(false);
  const [includeAnswerStatus, setIncludeAnswerStatus] = useState(false);
  const [csvExport, setCsvExport] = useState<CsvExport | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const selectionRequest = useRef(0);
  const openedInitial = useRef(false);
  useEffect(() => {
    if (!selected || !window.matchMedia("(width < 48rem)").matches) return;
    detailHeading.current?.focus({ preventScroll: true });
    detailHeading.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
  }, [selected]);
  useEffect(() => {
    let active = true;
    setLoading(true); setLoadError(""); setError(""); setSelected(null);
    Promise.all([api<ResponsePage>(`/api/forms/${id}/responses?${query}`), api<ResponsePage>(`/api/forms/${id}/responses?page=1`)]).then(([data, unfiltered]) => { if (active) { setResult(data); setUnfilteredTotal(unfiltered.total); } }).catch((cause) => { if (active) setLoadError(cause.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; selectionRequest.current++; };
  }, [id, query, attempt]);
  useEffect(() => {
    if (!loading && !loadError && initialResponseId && !openedInitial.current) {
      openedInitial.current = true;
      void open(initialResponseId);
    }
  }, [loading, loadError, initialResponseId]);

  function filter(page: number) { setCsvExport(null); setQuery(new URLSearchParams({ page: String(page), q: search, from, to }).toString()); }
  function clearFilters() { setCsvExport(null); setSearch(""); setFrom(""); setTo(""); setQuery("page=1"); }
  async function open(responseId: string) {
    const request = ++selectionRequest.current;
    setError("");
    try {
      const response = await api<SavedResponse>(`/api/forms/${id}/responses/${responseId}`);
      if (request === selectionRequest.current) setSelected(response);
    }
    catch (cause) { if (request === selectionRequest.current) setError(cause instanceof Error ? cause.message : "Could not load response."); }
  }
  const exportParams = new URLSearchParams(query);
  exportParams.delete("page");
  if (readableHeadings) exportParams.set("headings", "readable");
  if (includeAnswerStatus) exportParams.set("answerStatus", "1");
  const exportQuery = exportParams.toString();
  const continuation = csvExport?.query === exportQuery ? csvExport : null;
  async function exportCsv() {
    const exportPath = `/api/forms/${id}/export`;
    const params = new URLSearchParams(continuation ? new URL(continuation.path, location.origin).search : exportQuery);
    const part = continuation?.part ?? 1;
    let batch = Number(params.get("batch"));
    setExporting(true);
    setError("");
    try {
      let response = await fetch(`${exportPath}?${params}`);
      while (!response.ok) {
        const failure = await response.json();
        if (failure.code !== "EXPORT_SIZE" || batch === 1) throw new Error(failure.error);
        batch = batch ? Math.max(1, Math.floor(batch / 2)) : 100;
        params.set("batch", String(batch));
        response = await fetch(`${exportPath}?${params}`);
      }
      const next = response.headers.get("link")?.match(/^<([^>]+)>; rel="next"$/)?.[1];
      if (next && (!next.startsWith(exportPath + "?") || next === `${exportPath}?${params}`)) {
        throw new Error("Could not continue the CSV export.");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = batch ? `fold-${id}-part-${part}.csv` : `fold-${id}.csv`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setCsvExport(next ? { query: exportQuery, path: next, part: part + 1 } : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  }
  return <OwnerShell navigation={<FormNav id={id} active="responses" />}>
    <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Responses</h1>
        <p className="mt-3 text-muted-foreground">Original questions and answers, preserved with every submission.</p>
      </div>
      <div className="flex max-w-sm flex-col items-start gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Label className="gap-2">
            <input type="checkbox" className="size-4 accent-primary" checked={readableHeadings} disabled={exporting} onChange={event => {
              setReadableHeadings(event.target.checked);
              setCsvExport(null);
            }} />
            Readable CSV headings
          </Label>
          <Label>
            <input type="checkbox" className="size-4 accent-primary" checked={includeAnswerStatus} disabled={exporting} onChange={event => {
              setIncludeAnswerStatus(event.target.checked);
              setCsvExport(null);
            }} />
            Include answer status
          </Label>
          <Button variant="outline" aria-describedby={exportHelpId} onClick={exportCsv} disabled={exporting || loading || Boolean(loadError)}>
            {exporting ? "Preparing CSV…" : continuation ? "Download next CSV" : "Export CSV"}
          </Button>
        </div>
        <p id={exportHelpId} className="text-sm text-muted-foreground">
          Renamed questions can appear in multiple CSV columns. With the default headings, matching IDs in brackets identify the same question.
          If a cell is blank, check the column with the wording shown when that response was submitted.
        </p>
      </div>
    </div>
    <form className="mb-8 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => { event.preventDefault(); filter(1); }}><div className="space-y-2"><Label htmlFor="search">Search responses</Label><Input id="search" value={search} maxLength={200} onChange={(event) => setSearch(event.target.value)} placeholder="Answers or historical labels" /></div><div className="space-y-2"><Label htmlFor="from">From (UTC)</Label><DateFilter id="from" value={from} max={to} onChange={setFrom} /></div><div className="space-y-2"><Label htmlFor="to">To (UTC)</Label><DateFilter id="to" value={to} min={from} onChange={setTo} /></div><Button>Apply filters</Button></form>
    {error && <div className="mb-6"><ErrorNotice message={error} /></div>}
    {loadError ? <div className="space-y-3">
      <ErrorNotice message={loadError} />
      <Button variant="outline" onClick={() => retry(value => value + 1)}>Retry</Button>
    </div> : <Tabs value={view} onValueChange={setView}><TabsList aria-label="Response views" className="mb-6"><TabsTrigger value="responses" className="text-foreground/80">Responses</TabsTrigger><TabsTrigger value="summary" className="text-foreground/80">Summary</TabsTrigger></TabsList><TabsContent value="summary">{view === "summary" && <ResponseSummary id={id} query={query} />}</TabsContent><TabsContent value="responses">
    {loading ? <Loading /> : <div className="grid items-start gap-6 md:grid-cols-2"><section aria-label="Response list" className="min-w-0 space-y-3"><p className="mb-4 text-sm text-muted-foreground">{result.total} {result.total === 1 ? "response" : "responses"}{unfilteredTotal !== null && unfilteredTotal !== result.total ? ` of ${unfilteredTotal} total` : ""}</p>{result.records.length === 0 ? <Card className="shadow-none"><CardContent className="py-12 text-center"><h2 className="text-base font-semibold tracking-normal">{unfilteredTotal === 0 ? "No responses yet" : "No matching responses"}</h2><p className="mt-2 text-muted-foreground">{unfilteredTotal === 0 ? "Share your published form to start collecting responses." : "Try another search or clear your filters to see every response."}</p>{unfilteredTotal !== 0 && <Button className="mt-5" variant="outline" onClick={clearFilters}>Clear filters</Button>}</CardContent></Card> : result.records.map(record => <ResponseRow key={record.id} record={record} selected={selected?.id === record.id} onSelect={() => void open(record.id)} />)}<div className="flex flex-wrap items-center gap-3 pt-4"><Button variant="outline" disabled={result.page <= 1} onClick={() => { const params = new URLSearchParams(query); params.set("page", String(result.page - 1)); setQuery(params.toString()); }}>Previous</Button><span className="text-sm">Page {result.page}</span><Button variant="outline" disabled={result.page * result.pageSize >= result.total} onClick={() => { const params = new URLSearchParams(query); params.set("page", String(result.page + 1)); setQuery(params.toString()); }}>Next</Button></div></section>
      <section aria-label="Response detail" className="min-w-0">{selected ? <Card className="shadow-none"><CardContent className="space-y-5 p-6"><h2 ref={detailHeading} tabIndex={-1} className="scroll-mt-32 break-words text-base font-semibold tracking-normal focus-visible:outline-2 focus-visible:outline-ring">{selected.schemaSnapshot.title}</h2><p className="text-xs text-muted-foreground">{new Date(selected.createdAt).toLocaleString()}</p>{blocksOf(selected.schemaSnapshot).filter((block) => !isContent(block) && isBlockVisible(block, selected.answers)).map((block) => <div key={block.id}><h3 className="break-words text-sm font-medium">{block.label}</h3><p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{answerText(selected.answers[block.id]) || "No answer"}</p></div>)}</CardContent></Card> : <div className="rounded-lg border border-dashed p-8 text-sm text-muted-foreground">Select a response to see its original questions and answers.</div>}</section></div>}
    </TabsContent></Tabs>}
  </OwnerShell>;
}
