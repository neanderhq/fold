import { and, eq } from "drizzle-orm";
import { after } from "next/server.js";
import { isRecord, validId } from "../lib/form-schema";
import { getDb } from "./db";
import { HttpError, json, readJson } from "./http";
import { refuseInDemo } from "./demo";
import { forms, responseDeliveries, responseSettings } from "./schema";
import { alertConfiguration, alertsEnabled, changeAlerts } from "./response-alerts";
import { changeSheets, mappingIssue, publishedFields, sheetsUnavailable, type SheetsAccess } from "./google-sheets";
import { advanceMail } from "./mail-jobs";
import { cancelDeliveries, cancelRequestedAlerts, dispatchDelivery, recentDeliveries, requestAlertCancellations } from "./response-delivery";

type Owner = { id: string; email: string; emailVerified: boolean };

export async function deliverySettingsApi(request: Request, owner: Owner, workspaceId: string, formId: string, sheetsAccess: SheetsAccess | null) {
  const db = getDb();
  const owned = and(eq(forms.id, formId), eq(forms.workspaceId, workspaceId));
  if (request.method === "GET") {
    const [form] = await db.select({ id: forms.id, published: forms.published, isPublished: forms.isPublished }).from(forms).where(owned);
    if (!form) throw new HttpError(404, "Form not found.");
    const [row] = await db.select().from(responseSettings).where(eq(responseSettings.formId, formId));
    const settings = row?.alert ?? {};
    const address = owner.email.toLowerCase();
    const configured = alertConfiguration().configured;
    const sheets = row?.sheets;
    return json({ alert: {
      configured, address, available: owner.emailVerified || settings.address === address,
      enabled: alertsEnabled(settings, address),
      awaitingCode: settings.challenge?.address === address && settings.challenge.expiresAt > Date.now(),
    }, sheets: {
      shareWith: sheetsAccess?.shareWith ?? null,
      code: sheetsAccess && sheets?.setup && sheets.setup.expiresAt > Date.now() ? sheets.setup.code : null,
      publishedFields: sheetsAccess ? publishedFields(form.isPublished ? form.published : null) : [],
      connection: sheets?.connection ?? null,
      mappingIssue: sheets?.connection ? mappingIssue(sheets.connection, form.published) : null,
    }, recent: await recentDeliveries(formId) });
  }
  if (request.method !== "POST") throw new HttpError(405, "Method not allowed.");
  const body = await readJson(request);
  if (!isRecord(body) || typeof body.action !== "string") throw new HttpError(400, "Choose a delivery action.");
  const action = body.action;
  // A demo can only turn deliveries off: no alert email, Sheets access or resend.
  if (action !== "alert-disable" && action !== "sheets-disconnect") refuseInDemo();
  if (action === "retry") {
    const { responseId, kind } = body;
    if (!validId(responseId) || (kind !== "alert" && kind !== "sheets")) throw new HttpError(400, "Choose a delivery to retry.");
    const [form] = await db.select({ id: forms.id }).from(forms).where(owned);
    if (!form) throw new HttpError(404, "Form not found.");
    const [delivery] = await db.select({ responseId: responseDeliveries.responseId }).from(responseDeliveries)
      .where(and(eq(responseDeliveries.responseId, responseId), eq(responseDeliveries.formId, formId), eq(responseDeliveries.kind, kind)));
    if (!delivery) throw new HttpError(404, "Delivery not found.");
    if (kind === "sheets" && !sheetsAccess) throw new HttpError(409, sheetsUnavailable);
    const status = await dispatchDelivery(formId, responseId, kind, sheetsAccess, typeof body.retryKey === "string" ? body.retryKey : null);
    if (!status) throw new HttpError(409, "This delivery cannot be retried. Refresh its current status.");
    return json({ status });
  }
  const isAlert = ["alert-start", "alert-confirm", "alert-disable"].includes(action);
  if (!isAlert && !["sheets-start", "sheets-connect", "sheets-disconnect"].includes(action)) throw new HttpError(400, "Unknown delivery action.");
  const result = await db.transaction(async tx => {
    const [form] = await tx.select().from(forms).where(owned).for("update");
    if (!form) throw new HttpError(404, "Form not found.");
    const [row] = await tx.select().from(responseSettings).where(eq(responseSettings.formId, formId));
    const alert = isAlert ? await changeAlerts(tx, form, row?.alert ?? {}, owner, action, body.code) : null;
    const sheets = isAlert ? null : await changeSheets(row?.sheets ?? {}, form.isPublished ? form.published : null, body, sheetsAccess);
    const setting = alert ? { alert: alert.settings } : { sheets: sheets!.settings };
    await tx.insert(responseSettings).values({ formId, ...setting }).onConflictDoUpdate({
      target: responseSettings.formId, set: setting,
    });
    const recipientChanged = alert && row?.alert.address && alert.settings.address !== row.alert.address;
    const retireAlerts = action === "alert-disable" || recipientChanged;
    if (retireAlerts) await cancelDeliveries(tx, formId, "alert");
    const cancellations = retireAlerts ? await requestAlertCancellations(tx, formId) : [];
    if (action === "sheets-disconnect") await cancelDeliveries(tx, formId, "sheets");
    return { failure: alert?.error ?? sheets?.error, mailKey: alert?.mailKey, cancellations };
  });
  if (result.cancellations.length) after(() => cancelRequestedAlerts(formId, result.cancellations));
  if (result.failure) throw result.failure;
  if (result.mailKey) {
    const key = result.mailKey;
    const job = await db.transaction(async tx => {
      const [current] = await tx.select({ alert: responseSettings.alert }).from(responseSettings)
        .where(eq(responseSettings.formId, formId)).for("update");
      if (current?.alert.challenge?.mailKey === key && current.alert.challenge.expiresAt > Date.now()) {
        return advanceMail(tx, key);
      }
    });
    if (job?.state === "rejected" || job?.state === "expired") {
      throw new HttpError(502, "The mail service could not send the verification code. Try again in one minute.");
    }
    if (job?.state === "unconfirmed" || job?.state === "conflict") {
      throw new HttpError(503, "Verification email is unconfirmed. Check your inbox or request another code in one minute.");
    }
  }
  return json({ success: true });
}
