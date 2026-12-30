import { useState } from "react";
import { Copy, ExternalLink, Link2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { SavedForm } from "@/lib/form-types";
import { hasChanges } from "./form-context";

export function ShareDialog({ form, origin, busy, open, onOpenChange, onUnpublish }: {
  form: SavedForm; origin: string; busy: boolean; open: boolean; onOpenChange: (open: boolean) => void; onUnpublish: () => void;
}) {
  const [notice, setNotice] = useState("");
  const url = `${origin}/f/${form.id}`;
  const title = (form.published?.title ?? form.draft.title).replace(/[&"<>]/g, character => `&#${character.charCodeAt(0)};`);
  const embed = `<iframe src="${url}" title="${title}" width="100%" height="800" style="border:0" loading="lazy"></iframe>`;
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setNotice(`${label} copied.`); }
    catch { setNotice(`${label} could not be copied. Select the text and copy it yourself.`); }
  }
  return <Dialog open={open} onOpenChange={value => { setNotice(""); onOpenChange(value); }}>
    <DialogTrigger asChild><Button data-action="secondary" variant="outline" aria-label="Share"><Link2 aria-hidden="true" /><span className="max-sm:sr-only">Share</span></Button></DialogTrigger>
    <DialogContent className="fold-share-dialog" onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
      <DialogHeader><DialogTitle>Share your form</DialogTitle><DialogDescription>{form.isPublished ? hasChanges(form) ? "Your form is live. Your latest changes are not, until you publish them." : "Your form is live. Send people the link." : "This link works once you publish the form."}</DialogDescription></DialogHeader>
      <div className="grid gap-2"><Label htmlFor="public-link">Public link</Label>
        <div className="flex gap-2"><Input id="public-link" readOnly value={url} onFocus={event => event.currentTarget.select()} /><Button data-action="secondary" variant="outline" onClick={() => copy(url, "Link")}><Copy aria-hidden="true" />Copy link</Button></div>
        {form.isPublished && <a className="fold-text-link" href={url} target="_blank" rel="noreferrer">Open the live form<ExternalLink aria-hidden="true" /></a>}
      </div>
      <div className="grid gap-2"><Label htmlFor="embed">Show it inside a web page</Label>
        <Textarea id="embed" readOnly rows={3} value={embed} onFocus={event => event.currentTarget.select()} />
        <Button data-action="secondary" variant="outline" className="justify-self-start" onClick={() => copy(embed, "Code")}><Copy aria-hidden="true" />Copy code</Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">{notice}</p>
      {form.isPublished && <AlertDialog>
        <AlertDialogTrigger asChild><Button variant="ghost" className="-ml-3 justify-self-start" disabled={busy}>Unpublish form</Button></AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Unpublish “{form.published?.title}”?</AlertDialogTitle><AlertDialogDescription>Its link stops working at once, also for people who are filling it in now. Responses are kept. You can publish it again under the same link.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={onUnpublish}>Unpublish</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </DialogContent>
  </Dialog>;
}
