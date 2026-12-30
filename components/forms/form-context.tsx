"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { api, messageOf } from "@/lib/api-client";
import { exactDate } from "@/lib/dates";
import { blocksOf, draftIssues, type FormBlock, type FormSchema } from "@/lib/form-schema";
import type { FormListPage, SavedForm } from "@/lib/form-types";
import { patchKept } from "@/lib/use-api";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/workspace/toast";
import { useWorkspace } from "@/components/workspace/shell";
import { ErrorNotice } from "./shared";
import { sameDraft, useFormDraft, workingDraft } from "./use-form-draft";

export type FormOperation = "publish" | "unpublish" | "archive" | "restore";

function useOpenForm(id: string) {
  const { user, zone, setOpenForm, beforeSignOut } = useWorkspace();
  const state = useFormDraft(id, user.id, saved => {
    // The lists follow every change, so going back never shows an old name.
    const { title } = workingDraft(saved);
    patchKept("/api/forms?", (page: FormListPage) => ({ ...page, records: page.records.map(record => record.id === saved.id
      ? { ...record, title: title.trim() || saved.draft.title, publicTitle: saved.isPublished ? saved.published!.title : null, isPublished: saved.isPublished, archived: saved.archived, updatedAt: saved.updatedAt, hasChanges: hasChanges(saved) }
      : record) }));
  });
  const { form, draft, save, forget } = state;
  const [busy, setBusy] = useState<FormOperation | null>(null);
  const [error, setError] = useState("");
  const title = draft?.title.trim() || form?.draft.title || "Form";
  const archived = form?.archived ?? false;
  useEffect(() => { setOpenForm({ id, title, archived }); }, [id, title, archived, setOpenForm]);
  useEffect(() => () => setOpenForm(null), [setOpenForm]);
  useEffect(() => { beforeSignOut(() => save()); return () => beforeSignOut(null); }, [save, beforeSignOut]);
  // Options and limits of a type someone left, for when they come back to it.
  const remembered = useRef(new Map<string, FormBlock>());
  const issues = useMemo(() => draft ? draftIssues(draft) : [], [draft]);

  async function run(operation: FormOperation) {
    if (busy) return null;
    setBusy(operation); setError("");
    try {
      // Whatever was typed last goes out with it.
      if (!await save()) return null;
      const now = await api<SavedForm>(`/api/forms/${id}/${operation}`, "POST", operation === "publish" ? { expectedUpdatedAt: state.current()!.updatedAt } : {});
      state.accept(now);
      return now;
    } catch (cause) { setError(messageOf(cause)); return null; }
    finally { setBusy(null); }
  }
  return { ...state, id, zone, title, issues, busy, error, setError, run, remembered: remembered.current, forget };
}

export const hasChanges = (form: SavedForm) => form.isPublished && (Boolean(form.unfinished) || !sameDraft(form.draft, form.published));

const Context = createContext<ReturnType<typeof useOpenForm> | null>(null);
export function useForm() {
  const value = useContext(Context);
  if (!value) throw new Error("useForm needs the form layout");
  return value;
}

/** Holds the open form for its three tabs, so switching between them never interrupts what someone is typing. */
export function FormProvider({ id, children }: { id: string; children: ReactNode }) {
  const value = useOpenForm(id);
  usePanelFolded(usePathname() === `/forms/${id}`);
  const { conflict, draft, settle, zone } = value;
  return <Context.Provider value={value}>
    {children}
    <AlertDialog open={Boolean(conflict)}>
      <AlertDialogContent onEscapeKeyDown={event => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>This form was changed in another window</AlertDialogTitle>
          <AlertDialogDescription>Nothing is lost yet. Choose which version to keep.</AlertDialogDescription>
        </AlertDialogHeader>
        {conflict && draft && <dl className="fold-versions">
          <Version name="In this window" schema={draft} />
          <Version name={`Saved ${exactDate(conflict.updatedAt, zone)}`} schema={workingDraft(conflict)} />
        </dl>}
        <AlertDialogFooter>
          <Button data-action="secondary" variant="outline" onClick={() => { settle("theirs"); toast("You see the saved version now."); }}>Use the saved version</Button>
          <Button data-action="primary" onClick={() => settle("mine")}>Keep this window’s version</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </Context.Provider>;
}

function Version({ name, schema }: { name: string; schema: FormSchema }) {
  const blocks = blocksOf(schema);
  return <div><dt>{name}</dt><dd>{schema.title || "Untitled form"}</dd><dd>{blocks.length} {blocks.length === 1 ? "question" : "questions"}{blocks[0] ? `: ${blocks.slice(0, 3).map(block => block.label || "Untitled question").join(", ")}${blocks.length > 3 ? "…" : ""}` : ""}</dd></div>;
}

// The editor needs the width, so the side panel folds while it is open and returns afterwards.
// Someone who opens it there keeps it open there.
const memory = { left: "fold-panel-was-open", open: "fold-editor-panel-open" };
function usePanelFolded(editing: boolean) {
  useEffect(() => {
    if (!editing || !window.matchMedia("(min-width: 901px)").matches) return;
    const toggle = () => document.querySelector<HTMLButtonElement>('#app-sidebar [data-ui="rail-toggle"]');
    const isOpen = () => toggle()?.getAttribute("aria-expanded") === "true";
    let own = false;
    const press = () => { own = true; toggle()?.click(); own = false; };
    try {
      if (isOpen() && localStorage.getItem(memory.open) !== "true") { localStorage.setItem(memory.left, "true"); press(); }
    } catch { return; }
    const pressed = (event: MouseEvent) => {
      if (own || !(event.target as Element).closest?.('#app-sidebar [data-ui="rail-toggle"]')) return;
      try { localStorage.setItem(memory.open, String(!isOpen())); } catch { /* Not remembered. */ }
    };
    document.addEventListener("click", pressed, true);
    return () => {
      document.removeEventListener("click", pressed, true);
      try {
        if (localStorage.getItem(memory.left) === "true" && !isOpen()) press();
        localStorage.removeItem(memory.left);
      } catch { /* Not remembered. */ }
    };
  }, [editing]);
}

export function LoadProblem() {
  const { loadError, reload } = useForm();
  return <div className="grid justify-items-start gap-3"><ErrorNotice message={loadError} /><Button data-action="secondary" variant="outline" onClick={reload}>Try again</Button></div>;
}
