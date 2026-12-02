import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { parseAnswers } from "../lib/form-schema";
import type { DeliveryKind, DeliveryStatus } from "../lib/response-delivery";
import { getDb, type FoldTransaction } from "./db";
import { forms, mailJobs, responseDeliveries, responses, responseSettings, user, workspaces } from "./schema";
import { mappingIssue, syncResponse, type SheetsAccess } from "./google-sheets";
import { HttpError } from "./http";
import { alertsEnabled, responseAlertMessage } from "./response-alerts";
import { advanceMail, queueMail, retryRejectedMail, storedMail } from "./mail-jobs";
import { mailConfigured } from "./managed-email";

const mailWindow = 60 * 60_000;
const retryWindow = 23 * mailWindow;

async function currentOwnerEmail(db: FoldTransaction, workspaceId: string) {
  const [owner] = await db.select({ email: user.email }).from(workspaces)
    .innerJoin(user, eq(user.id, workspaces.ownerId)).where(eq(workspaces.id, workspaceId));
  return owner?.email ?? "";
}

export async function recordPublicResponse(formId: string, suppliedAnswers: unknown, sheetsAccess: SheetsAccess | null) {
  return getDb().transaction(async db => {
    const [form] = await db.select().from(forms)
      .where(and(eq(forms.id, formId), eq(forms.isPublished, true), eq(forms.archived, false))).for("update");
    if (!form?.published) throw new HttpError(404, "This form is not accepting responses.");
    const answers = parseAnswers(suppliedAnswers, form.published);
    const [response] = await db.insert(responses).values({ formId, answers, schemaSnapshot: form.published }).returning({ id: responses.id });
    const [settings] = await db.select().from(responseSettings).where(eq(responseSettings.formId, formId));
    const kinds: DeliveryKind[] = [];
    if (settings?.alert.enabled) {
      const email = await currentOwnerEmail(db, form.workspaceId);
      if (alertsEnabled(settings.alert, email)) {
        const message = responseAlertMessage(formId, response.id, email);
        if (message) {
          const mailKey = "fold-response-alert-" + response.id;
          await queueMail(db, mailKey, message, new Date(Date.now() + mailWindow), { responseId: response.id });
          await db.insert(responseDeliveries).values({ formId, responseId: response.id, kind: "alert", mailKey });
          kinds.push("alert");
        }
      }
    }
    if (sheetsAccess && settings?.sheets.connection) {
      await db.insert(responseDeliveries).values({ formId, responseId: response.id, kind: "sheets" });
      kinds.push("sheets");
    }
    return { responseId: response.id, kinds };
  });
}

export function cancelDeliveries(db: FoldTransaction, formId: string, kind: DeliveryKind) {
  return db.update(responseDeliveries)
    .set({ status: "cancelled", detail: null, updatedAt: new Date() })
    .where(and(eq(responseDeliveries.formId, formId), eq(responseDeliveries.kind, kind),
      inArray(responseDeliveries.status, kind === "alert" ? ["pending", "failed", "rejected"] : ["pending", "failed"])));
}

export function recentDeliveries(formId: string) {
  return getDb().select({ responseId: responseDeliveries.responseId, kind: responseDeliveries.kind,
    status: responseDeliveries.status, detail: responseDeliveries.detail, updatedAt: responseDeliveries.updatedAt,
    canCheckMail: sql<boolean>`coalesce(${mailJobs.state} <> 'conflict', false)`,
    retryKey: sql<string | null>`case when ${responseDeliveries.status} = 'rejected' then ${responseDeliveries.mailKey} end` })
    .from(responseDeliveries).leftJoin(mailJobs, eq(mailJobs.key, responseDeliveries.mailKey)).where(eq(responseDeliveries.formId, formId))
    .orderBy(sql`case when ${responseDeliveries.status} in ('pending','failed','queued','uncertain','rejected') then 0 else 1 end`, desc(responseDeliveries.updatedAt)).limit(40);
}

const alertDetails = {
  queued: "Neander queued this alert. The mail provider has not confirmed acceptance.",
  uncertain: "Mail acceptance is unconfirmed. Neander may try again, which can result in two copies.",
  rejected: "The mail provider rejected this alert. Fix the issue before choosing Retry delivery.",
  expired: "The send window closed. You can still open the saved response.",
} as const;

async function dispatchSheet(formId: string, responseId: string, access: SheetsAccess) {
  return getDb().transaction(async db => {
    // Serialize writes with disconnect/retry. The spreadsheet's marker also
    // makes retry safe if a committed provider write loses its acknowledgment.
    const [settings] = await db.select().from(responseSettings).where(eq(responseSettings.formId, formId)).for("update");
    const [form] = await db.select({ published: forms.published }).from(forms).where(eq(forms.id, formId));
    const record = and(eq(responseDeliveries.formId, formId), eq(responseDeliveries.responseId, responseId), eq(responseDeliveries.kind, "sheets"));
    const [row] = await db.select({ response: responses, status: responseDeliveries.status }).from(responseDeliveries)
      .innerJoin(responses, eq(responses.id, responseDeliveries.responseId)).where(record);
    if (!form || !row || (row.status !== "pending" && row.status !== "failed")) return null;
    const connection = settings?.sheets.connection;
    if (!connection) {
      await cancelDeliveries(db, formId, "sheets");
      return "cancelled" as const;
    }
    let detail = mappingIssue(connection, form.published);
    if (!detail && mappingIssue(connection, row.response.schemaSnapshot)) {
      detail = "This response was collected while the selected columns were unavailable. Its answers remain in Fold.";
    }
    if (!detail) detail = await syncResponse(access, connection, row.response);
    const status = detail ? "failed" : "delivered";
    await db.update(responseDeliveries).set({ detail, status, updatedAt: new Date() }).where(record);
    return status;
  });
}

export async function dispatchDelivery(formId: string, responseId: string, kind: DeliveryKind,
  sheetsAccess: SheetsAccess | null, retryKey: string | null = null): Promise<DeliveryStatus | null> {
  if (kind === "sheets") return sheetsAccess ? dispatchSheet(formId, responseId, sheetsAccess) : null;
  if (!mailConfigured()) return null;
  const db = getDb(), record = and(eq(responseDeliveries.formId, formId),
    eq(responseDeliveries.responseId, responseId), eq(responseDeliveries.kind, "alert"));
  async function settingsOwner(tx: FoldTransaction) {
    const [settings] = await tx.select().from(responseSettings).where(eq(responseSettings.formId, formId)).for("update");
    const [form] = await tx.select({ workspaceId: forms.workspaceId }).from(forms).where(eq(forms.id, formId));
    if (!settings || !form) return null;
    const email = await currentOwnerEmail(tx, form.workspaceId);
    return alertsEnabled(settings.alert, email) ? email : null;
  }
  const claim = await db.transaction(async tx => {
    const email = await settingsOwner(tx);
    const [row] = await tx.select({ delivery: responseDeliveries, createdAt: responses.createdAt }).from(responseDeliveries)
      .innerJoin(responses, eq(responses.id, responseDeliveries.responseId)).where(record);
    // No managed key means a historical direct SES or Resend send. It may
    // have reached the provider and must never be entered into this queue.
    const key = row?.delivery.mailKey;
    if (!key) return null;
    const job = await storedMail(tx, key);
    if (!job || ["accepted", "expired", "cancelled", "delivered"].includes(row.delivery.status)) return null;
    if (job.state === "rejected") {
      if (retryKey !== job.key || !email || job.recipient.toLowerCase() !== email.toLowerCase() ||
          Date.now() - row.createdAt.getTime() >= retryWindow) return null;
      const nextKey = "fold-response-alert-" + randomUUID();
      if (!await retryRejectedMail(tx, nextKey, job, new Date(Date.now() + mailWindow))) return null;
      await tx.update(responseDeliveries).set({ mailKey: nextKey, status: "uncertain",
        detail: alertDetails.uncertain, updatedAt: new Date() }).where(record);
      await tx.update(mailJobs).set({ state: "unconfirmed" }).where(eq(mailJobs.key, nextKey));
      return { key: nextKey, firstAttempt: true };
    }
    if (job.state === "pending") {
      if (!email || job.recipient.toLowerCase() !== email.toLowerCase()) {
        await tx.update(responseDeliveries).set({ status: "cancelled", detail: null, updatedAt: new Date() }).where(record);
        return null;
      }
      // Persist possible submission before I/O so opting out or restarting
      // cannot mistake a lost acknowledgment for a never-attempted send.
      await tx.update(mailJobs).set({ state: "unconfirmed" }).where(eq(mailJobs.key, key));
      await tx.update(responseDeliveries).set({ status: "uncertain", detail: alertDetails.uncertain, updatedAt: new Date() }).where(record);
      return { key, firstAttempt: true };
    }
    return { key, firstAttempt: false };
  });
  if (!claim) return null;
  return db.transaction(async tx => {
    const email = await settingsOwner(tx);
    const [current] = await tx.select({ key: responseDeliveries.mailKey }).from(responseDeliveries).where(record);
    if (current?.key !== claim.key) return null;
    const job = await storedMail(tx, claim.key);
    if (!job) return null;
    const canSubmit = Boolean(email && job.recipient.toLowerCase() === email.toLowerCase());
    const observed = await advanceMail(tx, claim.key, canSubmit, claim.firstAttempt);
    if (!observed) return null;
    const state = observed.state;
    const status: DeliveryStatus = state === "conflict" || state === "unconfirmed" ? "uncertain" : state;
    const detail = state === "conflict" ? "The mail service reported a conflicting request. Fold will not submit it again."
      : state === "unconfirmed" ? "Fold could not confirm that Neander saved this request. Check its status before trying again."
      : status in alertDetails ? alertDetails[status as keyof typeof alertDetails] : null;
    await tx.update(responseDeliveries).set({ status, detail, updatedAt: new Date() }).where(record);
    return status;
  });
}
