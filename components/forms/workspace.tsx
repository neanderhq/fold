"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, FileText, Plus } from "lucide-react";
import { authClient, useOwnerSession } from "@/app/auth-client";
import { api } from "@/lib/api-client";
import type { FormListItem, FormListPage, SavedForm } from "@/lib/form-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ErrorNotice, Loading, OwnerShell } from "./shared";
import { AuthShell } from "./auth-shell";
import { NewFormDialog } from "./new-form-dialog";

function SignIn() {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const fields = new FormData(event.currentTarget);
    const credentials = { email: String(fields.get("email")), password: String(fields.get("password")) };
    try {
      const result = register
        ? await authClient.signUp.email({ ...credentials, name: String(fields.get("name")).trim() })
        : await authClient.signIn.email(credentials);
      if (result.error) throw new Error(result.error.message || "Unable to sign in.");
      window.location.assign("/");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to sign in."); }
    finally { setBusy(false); }
  }
  return <AuthShell titleId="auth-title">
    <h1 id="auth-title" className="fold-auth-title">{register ? "Create your Neander Form Builder account" : "Welcome back"}</h1>
    <p className="fold-auth-description">{register ? "Set up a private workspace for your forms." : "Log in to your private Neander Form Builder workspace."}</p>
    <form onSubmit={submit} className="fold-auth-form" aria-busy={busy}>
      {register && <div className="fold-auth-field"><Label htmlFor="name">Your name</Label><Input id="name" name="name" autoComplete="name" required maxLength={100} /></div>}
      <div className="fold-auth-field"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} /></div>
      <div className="fold-auth-field">
        <div className="fold-auth-label-row"><Label htmlFor="password">Password</Label>{!register && <Link href="/forgot-password" className="fold-auth-forgot">Forgot password?</Link>}</div>
        <Input id="password" name="password" type="password" autoComplete={register ? "new-password" : "current-password"} required minLength={10} maxLength={128} />{register && <p className="text-xs text-muted-foreground">Use at least 10 characters.</p>}
      </div>
      {error && <ErrorNotice message={error} />}
      <Button className="fold-auth-submit" size="lg" disabled={busy}>{busy ? "Please wait…" : register ? "Create your workspace" : "Log in"}</Button>
    </form>
    <div className="fold-auth-secondary">
      <Button variant="secondary" onClick={() => { setRegister(!register); setError(""); }}>{register ? "Log in to an existing account" : "Create an account"}</Button>
    </div>
  </AuthShell>;
}

function Dashboard() {
  const router = useRouter();
  const [page, setPage] = useState<FormListPage>({ records: [], nextCursor: null });
  const [cursors, setCursors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [archived, setArchived] = useState(false);
  const [renaming, setRenaming] = useState<FormListItem | null>(null);
  const [title, setTitle] = useState("");
  const [starting, setStarting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, retry] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ status: archived ? "archived" : "active" });
    if (cursor) query.set("after", cursor);
    api<FormListPage>(`/api/forms?${query}`)
      .then(data => { if (active) setPage(data); })
      .catch(cause => { if (active) setLoadError(cause.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [archived, cursor, attempt]);
  function loadPage(nextCursors: string[]) {
    setLoading(true);
    setLoadError("");
    setCursors(nextCursors);
    retry(value => value + 1);
  }
  async function create(starter?: string) {
    setBusy(true);
    setError("");
    try {
      const form = await api<SavedForm>("/api/forms", "POST", starter ? { starter } : {});
      router.push(`/forms/${form.id}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create form."); setBusy(false); }
  }
  async function manage(form: FormListItem, operation: "duplicate" | "archive" | "restore" | "rename") {
    setBusy(true); setError("");
    try {
      await api(`/api/forms/${form.id}/${operation}`, "POST", operation === "rename" ? { title } : {});
      setRenaming(null);
      loadPage([]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update form."); }
    finally { setBusy(false); }
  }
  return <OwnerShell>
    <NewFormDialog open={starting} onOpenChange={open => { setStarting(open); setError(""); }} busy={busy} error={error} onCreate={starter => void create(starter)} />
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4"><div><p className="mb-2 text-sm text-muted-foreground">Your private workspace</p><h1 className="text-2xl font-semibold tracking-tight">My forms</h1><p className="mt-2 text-muted-foreground">Thoughtful questions. Answers that stay with you.</p></div><Button onClick={() => setStarting(true)} disabled={busy}><Plus />New form</Button></div>
    <Tabs value={archived ? "archived" : "active"} onValueChange={v => { setArchived(v === "archived"); loadPage([]); }}>
      <TabsList aria-label="Form status filter" className="mb-3 h-9 p-0.5">
        <TabsTrigger value="active" disabled={busy}>Active forms</TabsTrigger>
        <TabsTrigger value="archived" disabled={busy}>Archived forms</TabsTrigger>
      </TabsList>
      <TabsContent value={archived ? "archived" : "active"}>
    {error && !renaming && !starting && <div className="mb-6"><ErrorNotice message={error} /></div>}
    {loading ? <Loading /> : loadError ? <div className="space-y-3">
      <ErrorNotice message={loadError} />
      <Button variant="outline" onClick={() => loadPage(cursors)}>Retry</Button>
    </div> : page.records.length === 0 ? cursor ? <p>No more forms.</p> : <Card className="border-dashed shadow-none"><CardContent className="flex flex-col items-center px-6 py-16 text-center"><FileText className="mb-5 size-8 text-muted-foreground" /><h2 className="text-base font-semibold tracking-normal">{archived ? "No archived forms" : "Your first form starts here"}</h2><p className="mb-6 mt-2 max-w-sm text-muted-foreground">{archived ? "Archived forms keep their responses and can be restored." : "Build a form, share your link, and keep every answer in one place."}</p>{!archived && <Button onClick={() => setStarting(true)} disabled={busy}>Create a form<ArrowRight /></Button>}</CardContent></Card> : <div className="grid gap-4 sm:grid-cols-2">{page.records.map((form) => <Card key={form.id} className="min-w-0 shadow-none">
      <CardContent className="p-6">
        <div className="mb-6 flex items-center justify-between"><FileText className="size-5 text-muted-foreground" /><Badge variant={form.isPublished ? "default" : "secondary"}>{form.archived ? "Archived" : form.isPublished ? "Published" : "Draft"}</Badge></div>
        <Link href={`/forms/${form.id}`} className="fold-card-link rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"><h2 className="break-words text-base font-semibold tracking-normal hover:underline">{form.title}</h2></Link>
        <Link href={`/forms/${form.id}/responses`} className="fold-card-link mt-3 block text-sm text-primary underline underline-offset-4">{form.responseCount} {form.responseCount === 1 ? "response" : "responses"}</Link>
        <p className="mt-2 text-xs text-muted-foreground">Edited {new Date(form.updatedAt).toLocaleDateString()}</p>
        <div className="mt-5 flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => { setError(""); setRenaming(form); setTitle(form.title); }}>Rename</Button><Button variant="outline" size="sm" disabled={busy} onClick={() => manage(form, "duplicate")}>Duplicate</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => manage(form, form.archived ? "restore" : "archive")}>{form.archived ? "Restore" : "Archive"}</Button></div>
      </CardContent>
    </Card>)}</div>}
    {!loading && (cursor || (!loadError && page.nextCursor)) && <nav aria-label="Form pages" className="mt-4 flex gap-2">
      <Button variant="outline" disabled={busy || !cursor} onClick={() => loadPage(cursors.slice(0, -1))}>Previous page</Button>
      <Button variant="outline" disabled={busy || Boolean(loadError) || !page.nextCursor} onClick={() => { if (page.nextCursor) loadPage([...cursors, page.nextCursor]); }}>Next page</Button>
    </nav>}
    </TabsContent></Tabs>
    <Dialog open={Boolean(renaming)} onOpenChange={(open) => { if (!open && !busy) { setRenaming(null); setError(""); } }}><DialogContent><DialogHeader><DialogTitle>Rename form</DialogTitle><DialogDescription>This changes the draft title. Republish to update the public form.</DialogDescription></DialogHeader><form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (renaming) manage(renaming, "rename"); }}><Label htmlFor="rename-title">Form name</Label><Input disabled={busy} id="rename-title" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} />{error && <ErrorNotice message={error} />}<Button disabled={busy}>Save name</Button></form></DialogContent></Dialog>
  </OwnerShell>;
}

export function Workspace() {
  const { data: session, isPending, error } = useOwnerSession();
  if (isPending) return <div className="mx-auto max-w-5xl px-6"><Loading /></div>;
  if (error) return <main className="mx-auto max-w-md p-8"><ErrorNotice message="Could not load your session. Please refresh to try again." /></main>;
  return session ? <Dashboard /> : <SignIn />;
}
