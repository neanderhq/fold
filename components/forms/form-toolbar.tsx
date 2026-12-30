"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, Check, CircleDot, LoaderCircle, Send } from "lucide-react";
import { blocksOf, isContent, type DraftIssue } from "@/lib/form-schema";
import { plural } from "@/lib/dates";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/workspace/toast";
import { hasChanges, useForm } from "./form-context";
import { ErrorNotice, StatusPill } from "./shared";
import { ShareDialog } from "./share-dialog";

/** State on the left, sharing and publishing on the right. The same for questions and settings. */
export function FormToolbar({ showIssue, children }: { showIssue: (issue: DraftIssue) => void; children?: ReactNode }) {
  const { form, draft, issues, dirty, saving, problem, save, busy, run, error } = useForm();
  const [origin, setOrigin] = useState("");
  const [sharing, setSharing] = useState(false);
  const [review, setReview] = useState<string[]>([]);
  useEffect(() => { setOrigin(window.location.origin); }, []);
  if (!form || !draft) return null;

  const live = form.isPublished && form.published ? new Set(blocksOf(form.published).filter(block => !isContent(block) && block.required).map(block => block.id)) : null;
  const changed = hasChanges(form) || dirty;
  const [state, words] = problem ? ["error", problem.kind === "offline" ? "No connection. Kept on this device" : "Not saved"]
    : saving ? ["saving", "Saving…"] : dirty ? ["unsaved", "Saving soon…"] : ["saved", "All changes saved"];
  const Icon = { error: AlertCircle, saving: LoaderCircle, unsaved: CircleDot, saved: Check }[state]!;

  async function publish() {
    setReview([]);
    const again = form!.isPublished;
    if (await run("publish")) {
      setSharing(!again);
      if (again) toast("Your changes are live.");
    }
  }
  function askToPublish() {
    if (issues.length) { showIssue(issues[0]); return; }
    const added = live ? blocksOf(draft!).filter(block => !isContent(block) && block.required && !live.has(block.id)).map(block => block.label) : [];
    if (added.length) setReview(added);
    else void publish();
  }

  return <>
    <div className="fold-toolbar" role="group" aria-label="Form actions">
      <div className="fold-toolbar-state">
        <StatusPill form={{ ...form, hasChanges: changed }} />
        <span className="fold-save-status" role="status" aria-label="Draft save status" data-save-state={state}><Icon className={saving ? "animate-spin" : undefined} aria-hidden="true" /><span>{words}</span></span>
        {problem && <button type="button" className="fold-text-button" onClick={() => void save()}>Try again</button>}
        {issues.length > 0 && <button type="button" className="fold-text-button" data-tone="warning" onClick={() => showIssue(issues[0])}>{plural(issues.length, "thing")} to finish</button>}
      </div>
      <div className="fold-save-actions">
        {children}
        <ShareDialog form={form} origin={origin} busy={Boolean(busy)} open={sharing} onOpenChange={setSharing} onUnpublish={async () => {
          if (await run("unpublish")) toast("The form is closed. Its link no longer takes responses.");
        }} />
        {!form.archived && <Button data-action="primary" aria-busy={busy === "publish"} disabled={Boolean(busy) || (form.isPublished && !changed)} title={form.isPublished && !changed ? "Everything is live" : undefined} onClick={askToPublish}><Send aria-hidden="true" /><span>Publish{form.isPublished && <span className="max-md:sr-only"> changes</span>}</span></Button>}
        {form.archived && <Button data-action="primary" disabled={Boolean(busy)} onClick={async () => { if (await run("restore")) toast("Restored as a draft. Publish it to open its link again."); }}>Restore</Button>}
      </div>
    </div>
    {(error || problem?.kind === "other") && <div className="mb-4"><ErrorNotice message={error || problem!.message} /></div>}
    <AlertDialog open={review.length > 0} onOpenChange={open => { if (!open) setReview([]); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Review newly required questions</AlertDialogTitle>
          <AlertDialogDescription>From now on, people must answer {review.length === 1 ? "this question" : "these questions"} to send the form.</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-[35dvh] list-disc space-y-1 overflow-y-auto break-words pl-5 text-sm">{review.map((label, index) => <li key={index}>{label}</li>)}</ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Back to editing</AlertDialogCancel>
          <AlertDialogAction onClick={() => void publish()}>Publish changes</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
