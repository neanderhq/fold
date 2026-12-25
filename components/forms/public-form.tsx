"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { parseAnswers, type Answers, type FormSchema } from "@/lib/form-schema";
import { FoldBrand } from "./fold-brand";
import { ErrorNotice, Loading } from "./shared";
import { FormBody, FormConfirmation } from "./form-body";

type PublishedForm = FormSchema & { revision: string };

export function PublicForm({ id }: { id: string }) {
  const [schema, setSchema] = useState<PublishedForm | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const submitting = useRef(false);
  useEffect(() => { api<PublishedForm>(`/api/public/forms/${id}`).then(setSchema).catch((cause) => setError(cause.message)).finally(() => setLoading(false)); }, [id]);
  async function submit() {
    if (!schema || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError("");
    try { await api(`/api/public/forms/${id}`, "POST", { answers: parseAnswers(answers, schema), revision: schema.revision }); setSuccess(true); }
    catch (cause) { submitting.current = false; setError(cause instanceof Error ? cause.message : "Could not submit. Please try again."); }
    finally { setBusy(false); }
  }
  return <div className="fold-public fold-form-surface" data-form-appearance={schema?.appearance ?? "classic"}><header className="fold-public-header"><FoldBrand /></header><main className="fold-public-sheet">
    {loading ? <Loading /> : success && schema ? <FormConfirmation schema={schema} /> : schema ? <FormBody schema={schema} answers={answers} onChange={setAnswers} onComplete={submit} busy={busy} error={error} /> : <div className="py-12"><h1 className="text-2xl font-semibold tracking-tight">Form unavailable</h1><div className="mt-6"><ErrorNotice message={error || "This form is not accepting responses."} /></div></div>}
    <p className="mt-auto pt-20 text-xs text-muted-foreground">Made with Neander Form Builder</p>
  </main></div>;
}
