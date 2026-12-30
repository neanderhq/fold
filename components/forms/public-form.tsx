"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "@/lib/api-client";
import { keepAnswers, parseAnswers, safeLogo, type Answers, type FormSchema } from "@/lib/form-schema";
import { FoldBrand } from "./fold-brand";
import { ErrorNotice, ProductMark } from "./shared";
import { FormBody, FormConfirmation } from "./form-body";
import { AppLoader } from "@/components/house/motion";
import { Button } from "@/components/ui/button";

type PublishedForm = FormSchema & { revision: string };

// Kept for this tab only, so a reload loses nothing and the next person on a shared computer sees nothing.
const kept = {
  read(id: string): Answers { try { return JSON.parse(sessionStorage.getItem(`fold-answers:${id}`) ?? "{}") ?? {}; } catch { return {}; } },
  write(id: string, answers: Answers) { try { sessionStorage.setItem(`fold-answers:${id}`, JSON.stringify(answers)); } catch { /* Only this page has them. */ } },
  clear(id: string) { try { sessionStorage.removeItem(`fold-answers:${id}`); } catch { /* Nothing kept. */ } },
};

/** The owner's logo while the form loads, whole and on white, or ours when there is none or it does not load. */
function FormMark({ logo }: { logo?: string }) {
  const [missing, setMissing] = useState(false);
  const picture = useRef<HTMLImageElement>(null);
  // It can have failed before this page was awake.
  useEffect(() => { if (picture.current?.complete && !picture.current.naturalWidth) setMissing(true); }, []);
  return logo && safeLogo(logo) && !missing ? <span className="fold-heart-logo"><img ref={picture} src={logo} alt="" referrerPolicy="no-referrer" onError={() => setMissing(true)} /></span> : <ProductMark />;
}

/** `look` is known before the form is, so the page opens in its own colors. */
export function PublicForm({ id, look }: { id: string; look?: Pick<FormSchema, "appearance" | "logoUrl"> }) {
  const [schema, setSchema] = useState<PublishedForm | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; again?: boolean } | null>(null);
  const [changed, setChanged] = useState(false);
  const [success, setSuccess] = useState(false);
  const [attempt, retry] = useState(0);
  const submitting = useRef(false);
  const notice = useRef<HTMLDivElement>(null);
  const load = async () => {
    const form = await api<PublishedForm>(`/api/public/forms/${id}`);
    setAnswers(now => keepAnswers({ ...kept.read(id), ...now }, form));
    setSchema(form);
  };
  useEffect(() => { setError(null); load().catch(cause => setError({ message: messageOf(cause), again: (cause as ApiError).status !== 404 })); }, [id, attempt]);
  useEffect(() => { if (changed) { notice.current?.focus(); notice.current?.scrollIntoView({ block: "center" }); } }, [changed]);

  function change(next: Answers) { setAnswers(next); kept.write(id, next); }
  async function submit() {
    if (!schema || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(null); setChanged(false);
    const body = { answers: parseAnswers(answers, schema), revision: schema.revision };
    try {
      for (let round = 0; ; round++) {
        try { await api(`/api/public/forms/${id}`, "POST", body); break; }
        catch (cause) {
          // A crowd answering at once: wait a moment, each a little differently, and send again.
          if ((cause as ApiError).code !== "busy" || round === 4) throw cause;
          await new Promise(done => setTimeout(done, 2000 + Math.random() * 6000));
        }
      }
      kept.clear(id);
      setSuccess(true);
    } catch (cause) {
      if ((cause as ApiError).code === "refresh_required") {
        try { await load(); setChanged(true); } catch (failure) { setError({ message: messageOf(failure) }); }
      } else setError({ message: (cause as ApiError).offline ? "No connection. Your answers are kept. Send them again when you are back online." : messageOf(cause) });
    } finally { submitting.current = false; setBusy(false); }
  }
  const surface = { className: "fold-public fold-form-surface", "data-form-appearance": (schema ?? look)?.appearance ?? "classic" };
  if (!schema && !error) return <div {...surface}><AppLoader mark={<FormMark logo={look?.logoUrl} />} label="Loading form…" /></div>;
  return <div {...surface}><header className="fold-public-header"><FoldBrand /></header><main className="fold-public-sheet">
    {success && schema ? <FormConfirmation schema={schema} /> : schema ? <>
      {changed && <div ref={notice} tabIndex={-1} role="status" className="fold-changed-notice"><strong>This form was just updated.</strong> Your answers are kept. Please look through them and send the form again.</div>}
      <FormBody key={schema.revision} schema={schema} answers={answers} onChange={change} onComplete={submit} busy={busy} error={error?.message} />
    </> : error ? <div className="py-12"><h1 className="text-2xl font-semibold tracking-tight">{error.again ? "The form did not load" : "Form unavailable"}</h1><div className="mt-6 grid justify-items-start gap-4"><ErrorNotice message={error.message} />{error.again && <Button variant="outline" onClick={() => retry(value => value + 1)}>Try again</Button>}</div></div> : null}
    <p className="mt-auto pt-20 text-xs text-muted-foreground">Made with Neander Form Builder</p>
  </main></div>;
}
