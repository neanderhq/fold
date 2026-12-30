"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Archive, FileText, Files, Settings } from "lucide-react";
import { authClient } from "@/app/auth-client";
import { api, messageOf, signedInEvent, signedOutEvent } from "@/lib/api-client";
import { deviceZone } from "@/lib/dates";
import type { FormCounts, WorkspaceView } from "@/lib/form-types";
import { AppShell } from "@/components/house/app-shell";
import { PageEnter, SlideMark } from "@/components/house/motion";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePanelFold } from "./panel-fold";
import { SignInForm } from "./sign-in";
import { Toaster, toast } from "./toast";

/** The form that is open: its place in the header and its three tabs. */
export type OpenForm = { id: string; title: string; archived: boolean };
type Workspace = WorkspaceView & {
  zone: string;
  setCounts: (counts: FormCounts) => void;
  setWorkspace: (change: Partial<WorkspaceView["workspace"]>) => void;
  setUser: (change: Partial<WorkspaceView["user"]>) => void;
  openForm: OpenForm | null;
  setOpenForm: (form: OpenForm | null) => void;
  /** Runs before sign-out. Answers false when something typed is not saved. */
  beforeSignOut: (check: (() => Promise<boolean>) | null) => void;
};
const Context = createContext<Workspace | null>(null);
export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw new Error("useWorkspace needs the workspace layout");
  return value;
}

/** The pages hold no data of their own, so they are fetched ahead and a click never waits for the server. */
function ReadyLink(props: ComponentProps<typeof Link>) { return <Link prefetch {...props} />; }

export function WorkspaceShell({ view, children }: { view: WorkspaceView; children: ReactNode }) {
  const path = usePathname();
  usePanelFold(/^\/forms\/[^/]+(\/settings)?$/.test(path));
  const [user, changeUser] = useState(view.user);
  const [workspace, changeWorkspace] = useState(view.workspace);
  const [counts, setCounts] = useState(view.counts);
  const [openForm, setOpenForm] = useState<OpenForm | null>(null);
  const [zone, setZone] = useState(view.workspace.timeZone ?? "UTC");
  const [signingOut, setSigningOut] = useState(false);
  const [asking, setAsking] = useState(false);
  const [expired, setExpired] = useState(false);
  const check = useRef<(() => Promise<boolean>) | null>(null);
  useEffect(() => { setZone(workspace.timeZone ?? deviceZone()); }, [workspace.timeZone]);
  useEffect(() => {
    const ended = () => setExpired(true);
    window.addEventListener(signedOutEvent, ended);
    return () => window.removeEventListener(signedOutEvent, ended);
  }, []);

  const signOut = useCallback(async (sure = false) => {
    setSigningOut(true);
    try {
      if (!sure && check.current && !await check.current()) { setAsking(true); return; }
      const result = await authClient.signOut();
      if (result.error) throw new Error(result.error.message);
      window.location.assign("/");
    } catch (cause) { toast(messageOf(cause, "You could not be signed out. Please try again.")); }
    finally { setSigningOut(false); }
  }, []);
  async function signedIn() {
    const session = await api<{ user: { id: string } } | null>("/api/auth/get-session");
    // Someone else signed in on this device: start with their own pages.
    if (session?.user.id !== user.id) { window.location.assign("/"); return; }
    setExpired(false);
    window.dispatchEvent(new Event(signedInEvent));
  }

  const value = useMemo<Workspace>(() => ({
    user, workspace, counts, zone, openForm, setCounts, setOpenForm,
    setWorkspace: change => changeWorkspace(now => ({ ...now, ...change })),
    setUser: change => changeUser(now => ({ ...now, ...change })),
    beforeSignOut: next => { check.current = next; },
  }), [user, workspace, counts, zone, openForm]);

  const inForm = path.startsWith("/forms/");
  const archived = path === "/archived" || (inForm && openForm?.archived);
  const list = archived ? { label: "Archived forms", href: "/archived" } : { label: "Active forms", href: "/" };
  const inSettings = path.startsWith("/settings");
  const page = inSettings ? "/settings" : inForm ? path.split("/").slice(0, 3).join("/") : path;
  const name = workspace.name || "My workspace";
  const crumbs = [{ label: "Workspace" }, ...(inSettings ? [{ label: "Settings" }] : []), ...(path === "/" || path === "/archived" || inForm ? [list] : []), ...(inForm ? [{ label: openForm?.title ?? "Form" }] : [])];
  return <Context.Provider value={value}>
    <AppShell
      brand={{ name: "Neander Form Builder", href: "/", mark: <FileText aria-hidden="true" /> }}
      workspace={{ name, logo: workspace.logo }}
      groups={[{ caption: "Workspace", items: [
        { href: "/", label: "Active forms", icon: Files, count: counts.active },
        { href: "/archived", label: "Archived forms", icon: Archive, count: counts.archived },
      ] }]}
      manage={[{ href: "/settings/profile", label: "Settings", icon: Settings }]}
      account={{ page: { href: "/settings/profile", label: "Your settings" }, id: user.id, name: user.name, role: "Owner", email: user.email, image: user.image ?? undefined, signingOut, signOut: () => void signOut() }}
      current={inForm ? list.href : inSettings ? "/settings/profile" : path}
      crumbs={crumbs}
      headerEnd={inForm ? <FormTabs id={path.split("/")[2]} path={path} place="header" /> : undefined}
      link={ReadyLink}
    >
      {inForm && <FormTabs id={path.split("/")[2]} path={path} place="page" />}
      <PageEnter page={page}>{children}</PageEnter>
    </AppShell>
    <Toaster />
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Sign out without saving?</AlertDialogTitle>
          <AlertDialogDescription>Your latest changes to “{openForm?.title}” could not be saved. They are deleted from this device when you sign out.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Stay</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            try { Object.keys(localStorage).filter(key => key.startsWith(`fold-draft:${user.id}:`)).forEach(key => localStorage.removeItem(key)); } catch { /* Nothing is kept. */ }
            void signOut(true);
          }}>Sign out</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open={expired} onOpenChange={setExpired}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sign in again</DialogTitle>
          <DialogDescription>You were signed out. Sign in to go on where you are. What you typed is still here.</DialogDescription>
        </DialogHeader>
        <SignInForm email={user.email} onDone={signedIn} />
      </DialogContent>
    </Dialog>
  </Context.Provider>;
}

function FormTabs({ id, path, place }: { id: string; path: string; place: "header" | "page" }) {
  const tabs = [{ label: "Edit", href: `/forms/${id}` }, { label: "Responses", href: `/forms/${id}/responses` }];
  const open = path === `/forms/${id}/settings` ? tabs[0].href : path;
  return <nav aria-label="Form" data-slide-track="" data-place={place} className="fold-form-tabs">
    <SlideMark className="rounded-md bg-[var(--segment-active)] shadow-sm" />
    {tabs.map(tab => <ReadyLink key={tab.href} href={tab.href} aria-current={open === tab.href ? "page" : undefined}>{tab.label}</ReadyLink>)}
  </nav>;
}
