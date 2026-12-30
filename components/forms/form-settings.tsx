"use client";

import { Image as ImageIcon } from "lucide-react";
import { api } from "@/lib/api-client";
import { asBase64 } from "@/lib/as-base64";
import { appearances, ownLogo, safeLogo, type FormSchema } from "@/lib/form-schema";
import { PictureSetting } from "@/components/house/picture-setting";
import { SettingRow, SettingRows } from "@/components/house/setting-row";
import { Textarea } from "@/components/ui/textarea";
import { AppearancePicker } from "./appearance-picker";
import { hasChanges, useForm } from "./form-context";
import { ResponseAlerts } from "./response-alerts";

export type PreviewPage = "form" | "thanks";

/** The left half of the editor when "Settings" is chosen. `show` turns the preview to the page a setting is about. */
export function FormSettings({ show }: { show: (page: PreviewPage) => void }) {
  const { id, form, draft, updateDraft, busy, dirty, issues } = useForm();
  if (!form || !draft) return null;
  const edit = (change: Partial<FormSchema>) => updateDraft({ ...draft, ...change });
  const logo = draft.logoUrl ?? "", elsewhere = logo && !ownLogo(logo) && safeLogo(logo);
  return <div className="fold-form-settings">
    {(hasChanges(form) || dirty) && form.isPublished && <p className="fold-draft-hint">Everyone outside still sees the published version. Publish your changes to show the new one.</p>}
    <section><h2>Look</h2>
      <SettingRows>
        <SettingRow id="appearance" label="Style" help="Colors and letters of the form people fill in." control="wide"><AppearancePicker value={draft.appearance} disabled={busy === "publish"} onChange={(appearance: typeof appearances[number]) => edit({ appearance })} /></SettingRow>
        <PictureSetting id="logo" label="Logo" picture={safeLogo(logo) ? logo : null} empty={<ImageIcon aria-hidden="true" />}
          help={elsewhere ? "This logo is on another website, which can see who opens the form. Choose a picture to keep it here." : "Shown above the title of the form."}
          onSave={async file => {
            const logoUrl = file ? (await api<{ logoUrl: string }>(`/api/forms/${id}/logo`, "POST", { logo: await asBase64(file) })).logoUrl : "";
            show("form"); updateDraft(now => ({ ...now, logoUrl }));
          }} />
        {issues.filter(issue => issue.field === "logo").map(issue => <p key={issue.message} role="alert" className="fold-row-problem">{issue.message}</p>)}
      </SettingRows>
    </section>
    <section><h2>After sending</h2>
      <SettingRows>
        <SettingRow id="confirmation" label="Thank-you message" control="wide" help="Shown when the answers are saved."><Textarea id="confirmation" aria-labelledby="confirmation-label" aria-describedby="confirmation-help" rows={3} maxLength={2000} value={draft.confirmation ?? ""} placeholder="Your response has been saved." onFocus={() => show("thanks")} onChange={event => { show("thanks"); edit({ confirmation: event.target.value }); }} /></SettingRow>
        <ResponseAlerts id={id} />
      </SettingRows>
    </section>
  </div>;
}
