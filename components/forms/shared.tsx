"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { FoldBrand } from "./fold-brand";
import { LogOut, ChevronDown, UserRound } from "lucide-react";
import { authClient } from "@/app/auth-client";
import { api } from "@/lib/api-client";
import type { SavedForm } from "@/lib/form-types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";

export function ErrorNotice({ message }: { message: string }) {
  return <Alert variant="destructive" className="*:data-[slot=alert-description]:text-red-800 dark:*:data-[slot=alert-description]:text-red-300"><AlertDescription>{message}</AlertDescription></Alert>;
}

export function Loading() {
  return <div role="status" className="space-y-4 py-12"><span className="sr-only">Loading…</span><Skeleton className="h-8 w-48" /><Skeleton className="h-32 w-full" /></div>;
}

export function OwnerShell({ children, navigation, toolbar, wide = false, confirmLeave, scrollHeaderOnMobile = false }: {
  children: ReactNode;
  navigation?: ReactNode;
  toolbar?: ReactNode;
  wide?: boolean;
  confirmLeave?: () => boolean;
  scrollHeaderOnMobile?: boolean;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [owner, setOwner] = useState<{ name: string; email: string }>();
  useEffect(() => {
    let active = true;
    api<{ user: {name: string; email: string} } | null>("/api/auth/get-session")
      .then(session => { if (active) setOwner(session?.user); })
      .catch(() => { /* Keep sign out available even if profile lookup fails. */ });
    return () => { active = false; };
  }, []);
  const initials = owner?.name?.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  const accountLabel = owner ? `Account menu for ${owner.name || owner.email}` : "Account menu";
  async function logout() {
    if (confirmLeave && !confirmLeave()) return;
    setBusy(true);
    setError("");
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error(result.error.message || "Could not sign out.");
      window.location.assign("/");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sign out."); }
    finally { setBusy(false); }
  }
  return <div className="fold-workspace min-h-screen text-foreground">
    <header data-ui="shell-header" className={scrollHeaderOnMobile ? "fold-header fold-header-scroll-mobile" : "fold-header"}><div className="fold-header-inner">
      <Link href="/" className="fold-home" aria-label="Neander Form Builder home" onNavigate={event => { if (confirmLeave && !confirmLeave()) event.preventDefault(); }}><FoldBrand /></Link>
      {navigation || <nav aria-label="Breadcrumb" className="fold-form-nav"><span aria-current="page">My forms</span></nav>}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger data-ui="account" disabled={busy} className="ml-auto flex min-h-11 shrink-0 items-center gap-1 rounded-md hover:bg-muted">
          <span data-ui="avatar" className="grid size-8 place-items-center rounded-full bg-teal-100 text-xs font-semibold text-teal-900">
            {initials || <UserRound size={16} aria-hidden />}
          </span>
          <span className="sr-only">{accountLabel}</span>
          <ChevronDown aria-hidden className="size-4 text-muted-foreground"/>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {owner && <><DropdownMenuLabel className="break-words">{owner.name}
            <span className="block text-xs font-normal text-muted-foreground">{owner.email}</span>
          </DropdownMenuLabel><DropdownMenuSeparator /></>}
          <DropdownMenuItem onSelect={() => void logout()}><LogOut aria-hidden />Sign out</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div></header>
    {toolbar && <div className="fold-toolbar" role="group" aria-label="Form actions">{toolbar}</div>}
    <main className={wide ? "fold-builder" : "mx-auto max-w-6xl px-4 py-6 sm:p-6"}>{error && <div className="mb-6"><ErrorNotice message={error} /></div>}{children}</main>
  </div>;
}

export function FormNav({ id, active, confirmLeave, title }: { title?: string; id: string; active: "editor" | "responses" | "integrations"; confirmLeave?: () => boolean }) {
  const [savedTitle, setSavedTitle] = useState("");
  useEffect(() => {
    if (active === "editor") return;
    let current = true;
    api<SavedForm>(`/api/forms/${id}`).then(form => {
      if (current) setSavedTitle(form.draft.title);
    }).catch(() => { /* Retain navigation during form load failures. */ });
    return () => { current = false; };
  }, [id, active]);
  const formTitle = title || savedTitle || "Form";
  const pages = {
    editor: { label: "Editor", href: `/forms/${id}` },
    responses: { label: "Responses", href: `/forms/${id}/responses` },
    integrations: { label: "Integrations", href: `/forms/${id}/integrations` },
  };
  const guard = (event: { preventDefault(): void }) => {
    if (confirmLeave && !confirmLeave()) event.preventDefault();
  };
  return <nav aria-label="Breadcrumb" className="fold-form-nav">
    <Link className="hidden shrink-0 hover:text-foreground sm:inline" href="/" onNavigate={guard}>My forms</Link>
    <span aria-hidden className="hidden sm:inline">/</span>
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          {active === "editor"
            ? <span className="max-w-60 truncate" tabIndex={0}>{formTitle}</span>
            : <Link className="flex h-11 min-w-0 max-w-60 items-center hover:text-foreground" href={pages.editor.href}><span className="truncate">{formTitle}</span></Link>}
        </TooltipTrigger>
        <TooltipContent collisionPadding={12} className="max-w-[min(18rem,var(--radix-tooltip-content-available-width))] max-h-[min(12rem,var(--radix-tooltip-content-available-height))] overflow-y-auto [overflow-wrap:anywhere]">
          {formTitle}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
    <span aria-hidden>/</span>
    <div className="hidden items-center gap-1 sm:flex">
      {Object.entries(pages).map(([key, page]) =>
        <Button key={key} asChild variant={active === key ? "secondary" : "ghost"}>
          <Link aria-current={active === key ? "page" : undefined} href={page.href} onNavigate={guard}>{page.label}</Link>
        </Button>)}
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger className="flex min-h-11 shrink-0 items-center gap-1 font-medium text-foreground sm:hidden" aria-current="page">
        {pages[active].label}<ChevronDown size={16} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild><Link href="/" onNavigate={guard}>My forms</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        {Object.entries(pages).map(([key, page]) =>
          <DropdownMenuItem key={key} asChild className="min-h-11">
            <Link aria-current={active === key ? "page" : undefined} href={page.href} onNavigate={guard}>{page.label}</Link>
          </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </nav>;
}
