"use client";

import { useRouter } from "next/navigation";
import { appearances, safeLogo, type FormSchema } from "@/lib/form-schema";
import { SettingRow, SettingRows } from "@/components/house/setting-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AppearancePicker } from "./appearance-picker";
import { LoadProblem, useForm } from "./form-context";
import { FormToolbar } from "./form-toolbar";
import { ResponseAlerts } from "./response-alerts";
import { Loading } from "./shared";

export function FormSettings() {
  const { id, form, draft, loadError, updateDraft, busy } = useForm();
  const router = useRouter();
  if (!form || !draft) return loadError ? <LoadProblem /> : <Loading title="Form settings" />;
  const edit = (change: Partial<FormSchema>) => updateDraft({ ...draft, ...change });
  const badLogo = !safeLogo(draft.logoUrl ?? "");
  return <div className="fold-builder">
    <FormToolbar showIssue={issue => { if (issue.field === "logo") document.getElementById("logo")?.focus(); else router.push(`/forms/${id}`); }} />
    <div className="fold-settings-page">
      <div data-page-heading=""><div><h1>Form settings</h1><p>How this form looks and what happens after someone sends it.</p></div></div>
      <section className="grid gap-3"><h2>Look</h2>
        <SettingRows>
          <SettingRow id="appearance" label="Style" help="Colors and letters of the form people fill in." control="wide"><AppearancePicker value={draft.appearance} disabled={busy === "publish"} onChange={(appearance: typeof appearances[number]) => edit({ appearance })} /></SettingRow>
          <SettingRow id="logo" label="Logo" control="field" help="The web address of a picture, starting with https://. The website that holds it can see who opens the form." error={badLogo ? "Use a picture address that starts with https://" : undefined}>
            <Input id="logo" type="url" inputMode="url" value={draft.logoUrl ?? ""} maxLength={2000} placeholder="https://example.com/logo.png" aria-invalid={badLogo || undefined} aria-describedby="logo-help" onChange={event => edit({ logoUrl: event.target.value.trim() })} />
            {draft.logoUrl && <Button type="button" variant="ghost" onClick={() => { edit({ logoUrl: "" }); document.getElementById("logo")?.focus(); }}>Remove logo</Button>}
          </SettingRow>
        </SettingRows>
      </section>
      <section className="grid gap-3"><h2>After sending</h2>
        <SettingRows>
          <SettingRow id="confirmation" label="Thank-you message" control="wide" help="Shown when the answers are saved."><Textarea id="confirmation" aria-labelledby="confirmation-label" rows={3} maxLength={2000} value={draft.confirmation ?? ""} placeholder="Your response has been saved." onChange={event => edit({ confirmation: event.target.value })} /></SettingRow>
          <ResponseAlerts id={id} />
        </SettingRows>
      </section>
    </div>
  </div>;
}
