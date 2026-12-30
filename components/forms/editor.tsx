"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Monitor, Plus, Smartphone } from "lucide-react";
import { blocksOf, followUpControllers, isChoice, isContent, parseAnswers, parseSchema, safeLogo, type Answers, type DraftIssue, type FieldType, type FormBlock, type FormSchema } from "@/lib/form-schema";
import { messageOf } from "@/lib/api-client";
import { SlideMark } from "@/components/house/motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/workspace/toast";
import { Loading } from "./shared";
import { FormBody, FormConfirmation } from "./form-body";
import { BlockPicker } from "./block-picker";
import { LoadProblem, useForm } from "./form-context";
import { FormSettings, type PreviewPage } from "./form-settings";
import { FormToolbar } from "./form-toolbar";
import { QuestionCard } from "./question-card";
import { useCardDrag } from "./use-card-drag";

/** Questions or settings on the left, always the same preview on the right. The address says which of the two is open. */
export function Editor() {
  const { form, draft, updateDraft, loadError, issues, busy, setError, remembered } = useForm();
  const router = useRouter();
  const settings = usePathname().endsWith("/settings");
  const [picker, setPicker] = useState(false);
  const [preview, setPreview] = useState<"desktop" | "mobile">("desktop");
  const [selected, setSelected] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit");
  const [previewPage, setPreviewPage] = useState<PreviewPage>("form");
  const [round, setRound] = useState(0);
  const [moved, setMoved] = useState("");
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [previewNotice, setPreviewNotice] = useState("");
  const [pointed, setPointed] = useState<DraftIssue | null>(null);
  const formId = form?.id;
  useEffect(() => { if (formId && draft) setSelected(now => now ?? blocksOf(draft)[0]?.id ?? null); }, [formId]);
  useEffect(() => {
    // The other half opens first.
    if (!pointed || (pointed.field === "logo") !== settings) return;
    const field = pointed.blockId ? document.querySelector<HTMLElement>(`[data-block-id="${pointed.blockId}"] textarea`)
      : settings ? document.querySelector<HTMLElement>(".fold-form-settings [data-picture-button]") : document.getElementById("title");
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    setPointed(null);
  }, [pointed, settings]);
  // Each half keeps its place in the page. The preview beside it has a place of its own.
  const places = useRef({ questions: 0, settings: 0 }), side = settings ? "settings" : "questions";
  useEffect(() => {
    const keep = () => { places.current[side] = window.scrollY; };
    window.addEventListener("scroll", keep, { passive: true });
    return () => window.removeEventListener("scroll", keep);
  }, [side]);
  const before = useRef(side);
  useLayoutEffect(() => {
    if (before.current === side) return;
    before.current = side;
    window.scrollTo({ top: places.current[side], behavior: "instant" });
    if (side === "questions") setPreviewPage("form");
  }, [side]);

  // The preview keeps showing the last complete version while a question is being written.
  const complete = useMemo(() => { try { return draft && parseSchema(draft); } catch { return null; } }, [draft]);
  const lastComplete = useRef<FormSchema | null>(null);
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  if (complete) lastComplete.current = complete;
  const last = complete ?? lastComplete.current ?? form?.draft ?? null;
  // Name, look and texts are live even while a question is unfinished.
  const shown: FormSchema | null = last && draft && { ...last, title: draft.title.trim() || last.title, description: draft.description?.trim(), confirmation: draft.confirmation?.trim(), appearance: draft.appearance,
    logoUrl: safeLogo(draft.logoUrl ?? "") ? draft.logoUrl : last.logoUrl };
  const { list, drag, begin, cancel } = useCardDrag((_id, from, to) => {
    const old = blocksOf(latestDraft.current!);
    move(from, to);
    toast(`${isContent(old[from]) ? "Text" : "Question"} moved to place ${to + 1}`, { label: "Undo", run: () => {
      // The old order for what is still there. Later edits and new questions stay.
      const now = latestDraft.current!, all = blocksOf(now);
      const next = old.flatMap((item): FormBlock[] => { const block = all.find(other => other.id === item.id); return block ? [{ ...block, startsPage: item.startsPage }] : []; });
      all.forEach((block, index) => { if (!old.some(item => item.id === block.id)) next.splice(Math.min(index, next.length), 0, block); });
      changeBlocks(next, now);
    } });
  });
  useEffect(() => { if (busy || settings) cancel(); }, [busy, settings, cancel]);
  if (!form || !draft) return loadError ? <LoadProblem /> : <Loading title={settings ? "Form settings" : "Edit form"} />;
  const blocks = blocksOf(draft), shownBlocks = shown ? blocksOf(shown) : [];

  function edit(next: FormSchema) { updateDraft(next); setPreviewPage("form"); setPreviewNotice(""); setError(""); }
  function changeBlocks(next: FormBlock[], from = draft!) {
    const { question: _question, ...rest } = from;
    const [first, ...remaining] = next;
    edit({ ...rest, blocks: first?.startsPage ? [{ ...first, startsPage: undefined }, ...remaining] : next });
    setPreviewAnswers({});
  }
  function move(from: number, to: number) { const next = [...blocks]; const [block] = next.splice(from, 1); next.splice(to, 0, block); changeBlocks(next); }
  function addBlock(type: FieldType) {
    const content = type === "heading" || type === "description";
    const block: FormBlock = { id: crypto.randomUUID(), type, label: content ? "Your text" : "Your question", required: !content,
      ...(isChoice(type) ? { options: ["Option 1", "Option 2"] } : {}), ...(type === "rating" ? { min: 1, max: 5 } : {}) };
    changeBlocks([...blocks, block]); setSelected(block.id);
  }
  function duplicate(index: number) {
    const block = { ...blocks[index], id: crypto.randomUUID(), startsPage: undefined, ...(blocks[index].options ? { options: [...blocks[index].options!] } : {}) };
    const next = [...blocks]; next.splice(index + 1, 0, block); changeBlocks(next); setSelected(block.id);
  }
  function remove(index: number) {
    const block = blocks[index], after = blocks[index + 1]?.id;
    changeBlocks(blocks.filter(item => item.id !== block.id));
    setSelected(after ?? blocks[index - 1]?.id ?? null);
    toast(`${isContent(block) ? "Text" : "Question"} deleted`, { label: "Undo", run: () => {
      // Back to its old place in the form as it is now, so later edits stay.
      const now = latestDraft.current!, list = blocksOf(now);
      if (list.some(item => item.id === block.id)) return;
      const place = after ? list.findIndex(item => item.id === after) : -1;
      const next = [...list]; next.splice(place < 0 ? Math.min(index, list.length) : place, 0, block);
      changeBlocks(next, now); setSelected(block.id);
    } });
  }
  const showIssue = (issue: DraftIssue) => {
    setMobileView("edit");
    if ((issue.field === "logo") !== settings) router.push(`/forms/${form.id}${settings ? "" : "/settings"}`, { scroll: false });
    if (issue.blockId) setSelected(issue.blockId);
    setPointed(issue);
  };

  const halves = (place: "bar" | "pane") => <div role="group" aria-label="Builder view" data-slide-track="" data-place={place} className="fold-form-tabs fold-halves">
    <SlideMark className="rounded-md bg-[var(--segment-active)] shadow-sm" />
    {[{ label: "Questions", href: `/forms/${form.id}`, on: !settings }, { label: "Settings", href: `/forms/${form.id}/settings`, on: settings }].map(half =>
      <Link key={half.label} href={half.href} prefetch scroll={false} aria-current={half.on && (place === "pane" || mobileView === "edit") ? "page" : undefined} onClick={() => setMobileView("edit")}>{half.label}</Link>)}
    {place === "bar" && <button type="button" aria-pressed={mobileView === "preview"} onClick={() => setMobileView("preview")}>Preview</button>}
  </div>;

  return <div className="fold-builder">
    <h1 className="sr-only">{settings ? "Form settings" : "Edit form"}</h1>
    <FormToolbar showIssue={showIssue} />
    {halves("bar")}
    <div className="fold-split" data-view={mobileView}>
      <section aria-label="Form editor" className="fold-edit-pane">
        <div className="fold-halves-row">{halves("pane")}</div>
        {settings ? <FormSettings show={setPreviewPage} /> : <>
        <div className="fold-editor-intro">
          <Label htmlFor="title" className="sr-only">Form title</Label><Input id="title" value={draft.title} maxLength={200} placeholder="Name your form" className="fold-title-input" aria-invalid={!draft.title.trim() || undefined} onChange={event => edit({ ...draft, title: event.target.value })} />
          <Label htmlFor="form-description" className="sr-only">Form description</Label><Textarea id="form-description" value={draft.description ?? ""} maxLength={2000} placeholder="Add a short introduction…" className="fold-description-input" onChange={event => edit({ ...draft, description: event.target.value })} />
          {form.isPublished && form.published!.title !== draft.title.trim() && <p className="fold-draft-hint">Everyone outside still sees the name “{form.published!.title}”. Publish your changes to show the new one.</p>}
        </div>
        <p id="fold-reorder-help" className="sr-only">Drag questions to reorder them, or open one and use Move up and Move down.</p>
        <p role="status" className="sr-only">{moved}</p>
        <div className="fold-questions" ref={list}>
          {blocks.map((block, index) => <QuestionCard key={block.id} block={block} controllers={followUpControllers(blocks, index)} index={index} count={blocks.length} expanded={selected === block.id} disabled={busy === "publish"}
            issue={issues.find(issue => issue.blockId === block.id)?.message} remembered={remembered}
            dragged={drag?.id === block.id} onGrab={event => begin(event, block.id)} onSelect={() => setSelected(selected === block.id ? null : block.id)}
            onChange={next => changeBlocks(blocks.map(item => item.id === next.id ? next : item))}
            onMove={direction => { move(index, index + direction); setMoved(`${isContent(block) ? "Text" : "Question"} moved to place ${index + direction + 1} of ${blocks.length}`); }} onDuplicate={() => duplicate(index)} onDelete={() => remove(index)} />)}
          {drag && drag.from !== drag.to && <div className="fold-drop-line" aria-hidden="true" style={{ top: drag.line }} />}
          {issues.filter(issue => !issue.blockId && !issue.field).map(issue => <p key={issue.message} role="status" className="fold-issue">{issue.message}</p>)}
          <Button data-action="secondary" className="fold-add-block" variant="outline" disabled={blocks.length >= 50} onClick={() => setPicker(true)}><Plus aria-hidden="true" />Add question</Button>
          {blocks.length >= 50 && <p className="text-sm text-muted-foreground">A form holds up to 50 questions and texts.</p>}
        </div>
        </>}
      </section>
      <section aria-label="Draft preview" className="fold-preview-pane">
        <div className="fold-preview-toolbar"><div><h2 className="text-base font-semibold tracking-normal">Preview</h2><p className="fold-preview-caption">{complete ? "Try it here. Nothing is stored." : "Shows your last complete version."}</p></div>
          <div className="fold-preview-switches">
            <div className="fold-device-switch" role="group" aria-label="Preview page"><Button size="sm" variant="ghost" aria-pressed={previewPage === "form"} onClick={() => setPreviewPage("form")}>Form</Button><Button size="sm" variant="ghost" aria-pressed={previewPage === "thanks"} onClick={() => setPreviewPage("thanks")}>Thank-you page</Button></div>
            <div className="fold-device-switch" role="group" aria-label="Preview device"><Button size="sm" variant="ghost" aria-pressed={preview === "desktop"} onClick={() => setPreview("desktop")}><Monitor aria-hidden="true" />Desktop</Button><Button size="sm" variant="ghost" aria-pressed={preview === "mobile"} onClick={() => setPreview("mobile")}><Smartphone aria-hidden="true" />Phone</Button></div>
          </div></div>
        <div className={`fold-preview-sheet fold-form-surface ${preview === "mobile" ? "is-mobile" : ""}`} data-form-appearance={draft.appearance ?? "classic"}>
          {shown && previewPage === "thanks" && <><FormConfirmation schema={shown} preview /><Button variant="outline" onClick={() => { setPreviewPage("form"); setPreviewNotice(""); }}>Back to form</Button></>}
          {/* It stays behind the thank-you page, so the page and the test answers are still there afterwards. */}
          {shown && <div hidden={previewPage !== "form"}><FormBody key={`${round}:${shownBlocks.map(block => block.id + (block.startsPage ? "+" : "")).join(",")}`} schema={shown} answers={previewAnswers} onChange={setPreviewAnswers} preview error={previewNotice} onComplete={() => { try { parseAnswers(previewAnswers, shown); setPreviewNotice(""); setPreviewPage("thanks"); setRound(value => value + 1); } catch (cause) { setPreviewNotice(messageOf(cause)); } }} /></div>}
        </div>
      </section>
    </div>
    <BlockPicker open={picker} onOpenChange={setPicker} onSelect={addBlock} />
  </div>;
}
