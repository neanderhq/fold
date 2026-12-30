import type { AlertSettings } from "../lib/response-delivery";
import { resolveAuthBaseURL } from "./auth-base-url";
import { HttpError } from "./http";
import { mailConfigured, type MailMessage } from "./managed-email";
import { alertEmail } from "./alert-email";

export function alertConfiguration() {
  return { configured: mailConfigured() && Boolean(process.env.FOLD_APP_SECRET) };
}

export function alertsEnabled(settings: AlertSettings, email: string) {
  return Boolean(settings.enabled && settings.address === email.toLowerCase());
}

// Mail programs turn anything like an address into a link, so a name that contains one is left out.
const formName = (title: string) => /:\/\/|\w\.\w|@/.test(title) ? "one of your forms" : `“${title.length > 80 ? title.slice(0, 79) + "…" : title}”`;

/** `busy` is the last email of a full hour: it says that the next responses arrive without one. */
export function responseAlertMessage(form: { id: string; title: string }, responseId: string, email: string, busy = false): MailMessage | null {
  const origin = resolveAuthBaseURL();
  if (!origin || !process.env.FOLD_APP_SECRET) return null;
  const url = new URL(`/forms/${form.id}/responses`, origin);
  if (!busy) url.searchParams.set("response", responseId);
  const name = formName(form.title);
  const subject = busy ? `Many new responses to ${name}` : `New response to ${name}`;
  const instruction = busy
    ? "Your forms are getting many responses. For up to an hour, new ones are saved without a separate email."
    : `Someone has answered ${name}. Sign in to read the response.`;
  return {
    to: email, subject,
    text: `${instruction}\n\n${url.href}`,
    html: alertEmail({
      subject, instruction,
      action: { label: busy ? "See all responses" : "View response", url: url.href },
      footer: "You turned on emails for new responses in this form’s settings. You can turn them off there.",
    }),
  };
}

/** The switch in the form's settings. Emails only ever go to the address the owner signs in with. */
export function changeAlerts(current: AlertSettings, email: string, action: string): AlertSettings {
  if (action === "alert-disable") return { ...current, enabled: false, challenge: undefined };
  if (!alertConfiguration().configured) throw new HttpError(409, "Email is not available right now. Try again later.");
  return { ...current, address: email.toLowerCase(), enabled: true, challenge: undefined };
}
