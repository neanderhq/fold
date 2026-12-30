"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, CircleUserRound, KeyRound, LoaderCircle, Monitor, Moon, Search, Settings2, Sun, SunMoon } from "lucide-react";
import { api, messageOf } from "@/lib/api-client";
import { useApi } from "@/lib/use-api";
import type { WorkspaceView } from "@/lib/form-types";
import { ChoiceCards } from "@/components/house/choice-cards";
import { InitialsAvatar } from "@/components/house/initials-avatar";
import { InlineText } from "@/components/house/inline-text";
import { PictureSetting } from "@/components/house/picture-setting";
import { SecretInput } from "@/components/house/secret-input";
import { SettingRow, SettingRows } from "@/components/house/setting-row";
import { themeKey } from "@/components/house/theme";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "./shell";
import { toast } from "./toast";
import { ZonePicker } from "./zone-picker";

const groups = [
  { name: "You", sections: [
    { key: "profile", label: "Profile", icon: CircleUserRound, line: "Your name, your picture and the address you sign in with." },
    { key: "password", label: "Password", icon: KeyRound, line: "What you sign in with." },
    { key: "notifications", label: "Notifications", icon: Bell, line: "Choose the forms that email you when someone answers." },
    { key: "appearance", label: "Appearance", icon: SunMoon, line: "How the app looks on this device." },
  ] },
  { name: "Workspace", sections: [{ key: "general", label: "General", icon: Settings2, line: "Your company’s name, logo and time zone." }] },
];

// A name that is typed but not saved. Leaving asks first.
let unsaved = false;
const onDirty = (dirty: boolean) => { unsaved = dirty; };

export function SettingsFrame({ children }: { children: ReactNode }) {
  const path = usePathname(), router = useRouter(), row = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const open = groups.flatMap(group => group.sections).find(section => path === `/settings/${section.key}`);
  // On a phone the sections are one sideways row, so bring the open one into view.
  useEffect(() => {
    unsaved = false;
    const current = row.current?.querySelector<HTMLElement>("[aria-current=page]");
    if (current && row.current) row.current.scrollLeft = current.offsetLeft - (row.current.clientWidth - current.offsetWidth) / 2;
  }, [path]);
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => { if (unsaved) event.preventDefault(); };
    const click = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!unsaved || !link || link.target || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.origin !== location.origin) return;
      event.preventDefault(); event.stopPropagation();
      setLeaving(link.pathname + link.search);
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => { unsaved = false; window.removeEventListener("beforeunload", unload); document.removeEventListener("click", click, true); };
  }, []);
  return <>
    <div data-page-heading=""><div><h1>Settings</h1><p>Your account and your workspace.</p></div></div>
    <div className="fold-settings">
      <nav aria-label="Settings" data-stick=""><div ref={row}>
        {groups.map(group => <div key={group.name} role="group" aria-label={group.name}>
          <p>{group.name}</p>
          {group.sections.map(section => <Button key={section.key} variant="ghost" asChild><Link prefetch href={`/settings/${section.key}`} aria-current={section === open ? "page" : undefined}><section.icon aria-hidden="true" />{section.label}</Link></Button>)}
        </div>)}
      </div></nav>
      <section aria-labelledby="section-heading">
        <div><h2 id="section-heading">{open?.label}</h2><p>{open?.line}</p></div>
        {children}
      </section>
    </div>
    <AlertDialog open={leaving !== null} onOpenChange={next => { if (!next) setLeaving(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Leave without saving?</AlertDialogTitle><AlertDialogDescription>The name you typed is not saved yet.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Stay</AlertDialogCancel><AlertDialogAction onClick={() => { unsaved = false; if (leaving) router.push(leaving); }}>Leave</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}

export function ProfileSettings() {
  const { user, setUser } = useWorkspace();
  return <SettingRows>
    <InlineText id="name" label="Name" help="Shown at the foot of the side panel." value={user.name} maxLength={100} autoComplete="name" onDirty={onDirty}
      onSave={async name => { setUser(await api<Partial<WorkspaceView["user"]>>("/api/me", "PATCH", { name })); }} />
    <PictureSetting id="picture" label="Picture" help="Shown beside your name in the side panel." photo picture={user.image} empty={<InitialsAvatar id={user.id} name={user.name} />}
      onSave={async file => { setUser(await api<Partial<WorkspaceView["user"]>>("/api/me", "PATCH", { image: file && await asBase64(file) })); }} />
    <SettingRow id="email" label="Email" help="You sign in with this address, so it can’t be changed here.">{user.email}</SettingRow>
  </SettingRows>;
}

export function PasswordSettings() {
  return <SettingRows><SettingRow id="password" label="Password" help="After a change you stay signed in here. Every other device is signed out."><ChangePassword /></SettingRow></SettingRows>;
}

function ChangePassword() {
  const { user } = useWorkspace();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      await api("/api/me/password", "POST", { current: values.get("current"), next: values.get("next") });
      setOpen(false); toast("Password changed");
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); setError(""); } }}>
    <DialogTrigger asChild><Button type="button" variant="outline" data-action="secondary">Change password</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Change password</DialogTitle><DialogDescription>Every other device is signed out.</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={submit}>
        <input type="hidden" name="username" autoComplete="username" value={user.email} readOnly />
        <div className="grid gap-2"><Label htmlFor="current">Current password</Label><SecretInput id="current" name="current" what="current password" autoComplete="current-password" maxLength={128} required /></div>
        <div className="grid gap-2"><Label htmlFor="next">New password</Label><SecretInput id="next" name="next" what="new password" autoComplete="new-password" minLength={10} maxLength={128} required aria-describedby="next-help" /><p id="next-help" className="text-sm text-muted-foreground">10 characters or more.</p></div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" data-action="secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button><Button disabled={busy}>{busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}Change password</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

type Alerts = { configured: boolean; address: string; forms: { id: string; title: string; enabled: boolean }[] };
const firstForms = 50;

export function NotificationsSettings() {
  const { data, error, refresh } = useApi<Alerts>("/api/me/notifications", "notifications");
  const [wanted, setWanted] = useState<Record<string, boolean>>({}), [problems, setProblems] = useState<Record<string, string>>({});
  const [query, setQuery] = useState(""), [shown, setShown] = useState(firstForms);
  if (!data) return error ? <div data-panel="" className="grid justify-items-start gap-3 p-4"><p role="alert">{error.message}</p><Button variant="outline" data-action="secondary" onClick={() => void refresh()}>Try again</Button></div> : <SettingRows>{[1, 2, 3].map(item => <SettingRow key={item} id={`loading-${item}`} label=""><Skeleton className="h-5 w-9 rounded-full" /></SettingRow>)}</SettingRows>;
  if (!data.forms.length) return <SettingRows><SettingRow id="none" label="No active forms yet" help="Create a form first. Its switch then appears here."><Button asChild variant="outline" data-action="secondary"><Link href="/">Go to your forms</Link></Button></SettingRow></SettingRows>;
  async function change(id: string, on: boolean) {
    setWanted(now => ({ ...now, [id]: on })); setProblems(now => ({ ...now, [id]: "" }));
    try { await api(`/api/forms/${id}/integrations`, "POST", { action: on ? "alert-start" : "alert-disable" }); toast(on ? "Emails turned on" : "Emails turned off"); }
    catch (cause) { setProblems(now => ({ ...now, [id]: messageOf(cause) })); }
    await refresh();
    setWanted(({ [id]: _, ...rest }) => rest);
  }
  const words = query.trim().toLowerCase(), found = data.forms.filter(form => form.title.toLowerCase().includes(words));
  return <>
    <p className="text-sm text-muted-foreground">{data.configured ? `Emails go to ${data.address}, with a link to the response and without the answers.` : "Email is not available right now, so no form can send you one. Try again later."}</p>
    {data.forms.length > 10 && <div className="relative max-w-sm"><Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" /><Input type="search" className="pl-9" aria-label="Search forms" placeholder="Search forms" value={query} onChange={event => { setQuery(event.target.value); setShown(firstForms); }} /></div>}
    {found.length ? <SettingRows>
      {found.slice(0, shown).map(form => <SettingRow key={form.id} id={`alert-${form.id}`} control="switch" label={form.title || "Untitled form"} error={problems[form.id] || undefined}>
        <Switch id={`alert-${form.id}`} checked={wanted[form.id] ?? form.enabled} disabled={form.id in wanted || (!data.configured && !form.enabled)} onCheckedChange={on => void change(form.id, on)} />
      </SettingRow>)}
    </SettingRows> : <p role="status" className="text-sm text-muted-foreground">No form matches “{query}”.</p>}
    {found.length > shown && <Button className="justify-self-start" variant="outline" data-action="secondary" onClick={() => setShown(shown + firstForms)}>Show more forms</Button>}
  </>;
}

const themes = [
  { value: "system", label: "Same as computer", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];
const themeChosen = "fold:theme";
const watchTheme = (listener: () => void) => {
  const watch = new MutationObserver(listener);
  watch.observe(document.documentElement, { attributeFilter: ["class"] });
  window.addEventListener(themeChosen, listener);
  return () => { watch.disconnect(); window.removeEventListener(themeChosen, listener); };
};
const savedTheme = () => { try { return localStorage.getItem(themeKey) ?? "system"; } catch { return "system"; } };

export function AppearanceSettings() {
  const theme = useSyncExternalStore(watchTheme, savedTheme, () => "system");
  function choose(next: string) {
    try { if (next === "system") localStorage.removeItem(themeKey); else localStorage.setItem(themeKey, next); } catch { /* It then lasts for this visit. */ }
    document.documentElement.classList.toggle("dark", next === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : next === "dark");
    window.dispatchEvent(new Event(themeChosen));
  }
  return <SettingRows><SettingRow id="theme" control="wide" label="Theme" help="Only for this app on this device. The forms people fill in keep their own style."><ChoiceCards legend="Theme" options={themes} value={theme} onChange={choose} /></SettingRow></SettingRows>;
}

const asBase64 = (file: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result).split(",")[1]);
  reader.onerror = () => fail(new Error("This file couldn’t be read. Try again."));
  reader.readAsDataURL(file);
});

export function GeneralSettings() {
  const { workspace, setWorkspace } = useWorkspace();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const save = async (change: { name?: string; logo?: string | null; timeZone?: string | null }) => setWorkspace(await api<WorkspaceView["workspace"]>("/api/workspace", "PATCH", change));
  async function changeZone(timeZone: string | null) {
    setBusy(true); setError("");
    try { await save({ timeZone }); toast("Time zone saved"); } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(false); }
  }
  return <SettingRows>
    <InlineText id="company" label="Company name" help="Shown at the top of the side panel." value={workspace.name || "My workspace"} maxLength={80} autoComplete="organization" onDirty={onDirty} onSave={name => save({ name })} />
    <PictureSetting id="logo" label="Logo" help="Shown beside the company name in this app. A form has its own logo in the form’s settings." picture={workspace.logo} empty={<span aria-hidden="true">{(workspace.name || "My workspace").trim().slice(0, 1).toUpperCase()}</span>}
      onSave={async file => save({ logo: file && await asBase64(file) })} />
    <SettingRow id="zone" label="Time zone" help="Dates and times in this app, the date filter and the export use it." error={error}>
      <ZonePicker id="zone" label="Time zone" value={workspace.timeZone} empty="Same as each device" busy={busy} describedBy="zone-help" onChange={zone => void changeZone(zone)} />
    </SettingRow>
  </SettingRows>;
}
