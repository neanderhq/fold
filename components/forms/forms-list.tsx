"use client";

import { useDeferredValue, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Archive, ArchiveRestore, Copy, Ellipsis, FileText, Link2, Pencil, Plus, Trash2 } from "lucide-react";
import { api, messageOf } from "@/lib/api-client";
import { exactDate, plural, shortDate } from "@/lib/dates";
import type { FormListItem, FormListPage, SavedForm } from "@/lib/form-types";
import { dropKept, useApi } from "@/lib/use-api";
import { MultiSelect } from "@/components/house/multi-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useWorkspace } from "@/components/workspace/shell";
import { toast } from "@/components/workspace/toast";
import { Confirm, EmptyList, ListProblem, Pager } from "./list-parts";
import { NewFormDialog } from "./new-form-dialog";
import { ErrorNotice, StatusPill } from "./shared";

const states = [{ value: "published", label: "Published" }, { value: "changes", label: "Unpublished changes" }, { value: "draft", label: "Draft" }];

export function FormsList({ archived }: { archived: boolean }) {
  const router = useRouter(), params = useSearchParams();
  const { zone, setCounts } = useWorkspace();
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1") || 1);
  const status = (params.get("state") ?? "").split(",").filter(value => states.some(state => state.value === value));
  const [search, setSearch] = useState("");
  const words = useDeferredValue(search.trim());
  const [starting, setStarting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<FormListItem | null>(null);
  const [asking, setAsking] = useState<{ form: FormListItem; about: "archive" | "delete" } | null>(null);

  const query = new URLSearchParams({ status: archived ? "archived" : "active", page: String(page) });
  if (words) query.set("q", words);
  if (status.length && !archived) query.set("state", status.join(","));
  const { data, waiting, error: loadError, refresh } = useApi<FormListPage>(`/api/forms?${query}`, archived ? "archived" : "active");
  useEffect(() => { if (data) setCounts(data.counts); }, [data?.counts.active, data?.counts.archived, setCounts]);
  // The last form of a page was archived or deleted.
  useEffect(() => { if (data && data.page === page && page > 1 && !data.records.length) go({ page: Math.max(1, Math.ceil(data.total / data.pageSize)) }); }, [data, page]);

  function go(change: { page?: number; state?: string[] }) {
    const next = new URLSearchParams();
    const wanted = change.state ?? status, number = change.page ?? 1;
    if (wanted.length) next.set("state", wanted.join(","));
    if (number > 1) next.set("page", String(number));
    window.history.replaceState(null, "", `${archived ? "/archived" : "/"}${next.size ? `?${next}` : ""}`);
  }
  async function changed() { dropKept("/api/forms?"); await refresh(); }
  async function create(starter?: string) {
    setCreating(true); setError("");
    try {
      const form = await api<SavedForm>("/api/forms", "POST", starter ? { starter } : {});
      dropKept("/api/forms?");
      router.push(`/forms/${form.id}`);
    } catch (cause) { setError(messageOf(cause)); setCreating(false); }
  }
  const act = (form: FormListItem, operation: string, body: object = {}) => api<SavedForm>(`/api/forms/${form.id}/${operation}`, "POST", body);
  async function attempt(run: () => Promise<void>) { try { await run(); } catch (cause) { toast(messageOf(cause)); } }
  const restore = (form: FormListItem, message = "Restored as a draft. Publish it to open its link again.") => attempt(async () => { await act(form, "restore"); await changed(); toast(message, { label: "Open form", run: () => router.push(`/forms/${form.id}`) }); });
  async function archive(form: FormListItem) {
    await act(form, "archive");
    await changed();
    // A live form comes back as a draft, so Undo would promise too much there.
    toast(`“${form.title}” is archived.`, form.isPublished ? undefined : { label: "Undo", run: () => void restore(form, `“${form.title}” is back.`) });
  }

  const rows = data?.records ?? [], filtered = Boolean(words || status.length);
  const noun = archived ? "archived forms" : "forms";
  const total = data?.total ?? 0;
  return <>
    <div data-page-heading="" className="fold-page-head">
      <div><h1>{archived ? "Archived forms" : "Active forms"}</h1><p>{archived ? "Closed to new responses. Their responses are kept." : "Build a form, share its link and read the answers."}</p></div>
      {!archived && <Button data-action="primary" onClick={() => setStarting(true)}><Plus aria-hidden="true" />New form</Button>}
    </div>
    <div className="grid gap-4">
      <div data-list-tools="">
        {!archived && <MultiSelect label="Status" all="All statuses" many="statuses" options={states} value={status} onChange={state => go({ state })} className="md:w-48" />}
        <label data-list-search=""><span className="sr-only">Search {noun}</span>
          <Input type="search" placeholder="Search forms" value={search} maxLength={200} onChange={event => { setSearch(event.target.value); if (page > 1) go({ page: 1 }); }} />
        </label>
      </div>
      <span role="status" className="sr-only">{waiting ? "Loading forms…" : words ? `${plural(total, "form")} found` : ""}</span>
      {loadError ? <ListProblem message={loadError.message} retry={() => void refresh()} /> :
        <div data-table-frame="" role="region" tabIndex={0} aria-label={archived ? "Archived forms" : "Active forms"} aria-busy={waiting} className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead data-list-count="" className="min-w-56 whitespace-nowrap tabular-nums">{data ? plural(total, "form") : <Skeleton data-loader="shimmer" className="h-4 w-16" />}</TableHead>
              {!archived && <TableHead>Status</TableHead>}
              <TableHead className="text-right">Responses</TableHead>
              <TableHead>Last edited</TableHead>
              <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {!data && [0, 1, 2].map(row => <TableRow key={row} aria-hidden="true">{(archived ? [56, 10, 24, 8] : [56, 24, 10, 24, 8]).map((width, cell) => <TableCell key={cell}><Skeleton data-loader="shimmer" className={cell ? "h-5" : "h-10"} style={{ width: width * 4 }} /></TableCell>)}</TableRow>)}
              {rows.map(form => <TableRow key={form.id} data-press-row="" onClick={event => { if (!(event.target as Element).closest("a, button, [role=menu]") && !window.getSelection()?.toString()) router.push(`/forms/${form.id}`); }}>
                <TableCell>
                  <div className="fold-name-cell">
                    <Link href={`/forms/${form.id}`} title={form.title}>{form.title}</Link>
                    {form.publicTitle && form.publicTitle !== form.title ? <span title={form.publicTitle}>Live as “{form.publicTitle}”</span> : form.description && <span title={form.description}>{form.description}</span>}
                  </div>
                </TableCell>
                {!archived && <TableCell><StatusPill form={form} /></TableCell>}
                <TableCell className="text-right tabular-nums">{form.responseCount ? <Link className="fold-quiet-link" href={`/forms/${form.id}/responses`} aria-label={`${plural(form.responseCount, "response")} to ${form.title}`}>{form.responseCount.toLocaleString("en-US")}</Link> : <span className="text-muted-foreground">0</span>}</TableCell>
                <TableCell className="whitespace-nowrap"><time dateTime={form.updatedAt} title={exactDate(form.updatedAt, zone)}>{shortDate(form.updatedAt, zone)}</time></TableCell>
                <TableCell data-compact-actions="">
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More actions for ${form.title}`}><Ellipsis aria-hidden="true" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setRenaming(form)}><Pencil aria-hidden="true" />Rename</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void attempt(async () => { const copy = await act(form, "duplicate"); await changed(); toast(archived ? "The copy is in Active forms." : "Copy created.", { label: "Open copy", run: () => router.push(`/forms/${copy.id}`) }); })}><Copy aria-hidden="true" />Duplicate</DropdownMenuItem>
                      {form.isPublished && <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(`${location.origin}/f/${form.id}`).then(() => toast("Link copied."), () => toast("The link could not be copied. Open the form and use Share."))}><Link2 aria-hidden="true" />Copy link</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      {archived ? <>
                        <DropdownMenuItem onSelect={() => void restore(form)}><ArchiveRestore aria-hidden="true" />Restore</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onSelect={() => setAsking({ form, about: "delete" })}><Trash2 aria-hidden="true" />Delete</DropdownMenuItem>
                      </> : <DropdownMenuItem onSelect={() => { if (form.isPublished) setAsking({ form, about: "archive" }); else void attempt(() => archive(form)); }}><Archive aria-hidden="true" />Archive</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>)}
            </TableBody>
          </Table>
          {data && !rows.length && (filtered
            ? <EmptyList filtered icon={null} title="No matching forms" action={<Button data-action="secondary" variant="outline" onClick={() => { setSearch(""); go({ state: [] }); }}>Clear filters</Button>}>Try another word or clear the filters.</EmptyList>
            : archived ? <EmptyList filtered={false} icon={<Archive />} title="No archived forms" action={<Button data-action="secondary" variant="outline" asChild><Link href="/">See active forms</Link></Button>}>Archive a form you no longer need. Its responses stay here.</EmptyList>
            : <EmptyList filtered={false} icon={<FileText />} title="No forms yet" action={<Button data-action="primary" onClick={() => setStarting(true)}><Plus aria-hidden="true" />New form</Button>}>Create your first form, share its link and read the answers here.</EmptyList>)}
        </div>}
      {data && <Pager page={page} pageSize={data.pageSize} total={total} noun="forms" onChange={number => go({ page: number })} />}
    </div>
    <NewFormDialog open={starting} onOpenChange={open => { if (!creating) { setStarting(open); setError(""); } }} busy={creating} error={error} onCreate={starter => void create(starter)} />
    <RenameDialog key={renaming?.id ?? ""} form={renaming} close={() => setRenaming(null)} save={async title => { await act(renaming!, "rename", { title }); await changed(); toast(renaming!.isPublished ? "Name saved. Publish the form to show it on the live form too." : "Name saved."); }} />
    <Confirm open={asking?.about === "archive"} onOpenChange={() => setAsking(null)} title={`Archive “${asking?.form.title}”?`} action="Archive" destructive={false} run={() => archive(asking!.form)}>
      This form is live. Its link stops working at once, also for people who are filling it in now. Its responses are kept.
    </Confirm>
    <Confirm open={asking?.about === "delete"} onOpenChange={() => setAsking(null)} title={`Delete “${asking?.form.title}”?`} action="Delete form" run={async () => { await api(`/api/forms/${asking!.form.id}`, "DELETE"); await changed(); toast(`“${asking!.form.title}” is deleted.`); }}>
      {asking?.form.responseCount ? `The form and its ${plural(asking.form.responseCount, "response")} are deleted for good. This can’t be undone.` : "The form is deleted for good. This can’t be undone."}
    </Confirm>
  </>;
}

function RenameDialog({ form, close, save }: { form: FormListItem | null; close: () => void; save: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState(form?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Dialog open={Boolean(form)} onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent>
    <form className="grid gap-4" onSubmit={async event => {
      event.preventDefault();
      if (!title.trim()) { setError("Give the form a name."); return; }
      setBusy(true); setError("");
      try { await save(title.trim()); close(); } catch (cause) { setError(messageOf(cause)); setBusy(false); }
    }}>
      <DialogHeader><DialogTitle>Rename form</DialogTitle><DialogDescription>{form?.isPublished ? "People see the new name after you publish the form again." : "The name also stands at the top of the form."}</DialogDescription></DialogHeader>
      <div className="grid gap-2"><Label htmlFor="rename-title">Form name</Label><Input id="rename-title" value={title} maxLength={200} aria-invalid={Boolean(error) || undefined} onChange={event => setTitle(event.target.value)} /></div>
      {error && <ErrorNotice message={error} />}
      <DialogFooter><Button type="button" data-action="secondary" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button data-action="primary" aria-busy={busy} disabled={busy}>Save name</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
