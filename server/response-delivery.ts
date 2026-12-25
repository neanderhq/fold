import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { parseAnswers, type FormSchema } from "../lib/form-schema";
import type { DeliveryKind, DeliveryStatus } from "../lib/response-delivery";
import { getDb, type FoldTransaction } from "./db";
import { forms, mailJobs, responseDeliveries, responses, responseSettings, user, workspaces } from "./schema";
import { mappingIssue, syncResponse, type SheetsAccess } from "./google-sheets";
import { HttpError } from "./http";
import { alertsEnabled, responseAlertMessage } from "./response-alerts";
import { advanceMail, cancelAlertMail, queueMail, retryRejectedMail, storedMail, type MailJobState } from "./mail-jobs";
import { mailConfigured } from "./managed-email";
import { consumeRateLimit } from "./recovery-rate-limit";

const mailWindow = 60 * 60_000;
const retryWindow = 23 * mailWindow;
const workspaceSubmissionsPerMinute = 600;

async function currentOwnerEmail(db: FoldTransaction, workspaceId: string) {
  const [owner] = await db.select({ email: user.email }).from(workspaces)
    .innerJoin(user, eq(user.id, workspaces.ownerId)).where(eq(workspaces.id, workspaceId));
  return owner?.email ?? "";
}

export function publishedSchemaRevision(schema: FormSchema) {
  // Both callers hash the published JSONB value read from the database.
  return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
}

export async function recordPublicResponse(formId: string, suppliedAnswers: unknown, revision: unknown, sheetsAccess: SheetsAccess | null) {
  const database = getDb();
  const accepting = and(eq(forms.id, formId), eq(forms.isPublished, true), eq(forms.archived, false));
  const configured = Number(process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE);
  const perForm = Number.isInteger(configured) && configured > 0 && configured <= workspaceSubmissionsPerMinute
    ? configured : 60;

  return database.transaction(async db => {
    const [form] = await db.select().from(forms)
      .where(accepting).for("update");
    if (!form?.published) throw new HttpError(404, "This form is not accepting responses.");
    if (revision !== publishedSchemaRevision(form.published)) {
      throw new HttpError(409, "This form has changed. Refresh the page before submitting.", "refresh_required");
    }
    const answers = parseAnswers(suppliedAnswers, form.published);
    const formBudget = await consumeRateLimit(`public-submission:form:${form.id}`, { window: 60, max: perForm }, db);
    if (!formBudget.allowed) throw new HttpError(429, "Too many submissions. Please try again shortly.");
    const workspaceBudget = await consumeRateLimit(`public-submission:workspace:${form.workspaceId}`, { window: 60, max: workspaceSubmissionsPerMinute }, db);
    if (!workspaceBudget.allowed) throw new HttpError(429, "Too many submissions. Please try again shortly.");

    const [response] = await db.insert(responses).values({ formId, answers, schemaSnapshot: form.published }).returning({ id: responses.id });
    const [settings] = await db.select().from(responseSettings).where(eq(responseSettings.formId, formId));
    const kinds: DeliveryKind[] = [];
    if (settings?.alert.enabled) {
      const email = await currentOwnerEmail(db, form.workspaceId);
      if (alertsEnabled(settings.alert, email)) {
        const message = responseAlertMessage(formId, response.id, email);
        if (message && (await consumeRateLimit(`public-submission:alerts:${form.workspaceId}`, { window: 3600, max: 20 }, db)).allowed) {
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

export function requestAlertCancellations(db: FoldTransaction, formId: string) {
  return db.update(responseDeliveries)
    .set({ cancelRequested: true, updatedAt: new Date() })
    .where(and(eq(responseDeliveries.formId, formId), eq(responseDeliveries.kind, "alert"),
      isNotNull(responseDeliveries.mailKey), inArray(responseDeliveries.status, ["queued", "uncertain"])))
    .returning({ responseId: responseDeliveries.responseId });
}

export function recentDeliveries(formId: string) {
  return getDb().select({ responseId: responseDeliveries.responseId, kind: responseDeliveries.kind,
    status: responseDeliveries.status, detail: responseDeliveries.detail, updatedAt: responseDeliveries.updatedAt,
    canCheckMail: sql<boolean>`coalesce(${mailJobs.state} <> 'conflict', false)
      and not (${responseDeliveries.cancelRequested} and ${responseDeliveries.status} = 'rejected')`,
    retryKey: sql<string | null>`case when ${responseDeliveries.status} = 'rejected'
      and not ${responseDeliveries.cancelRequested} then ${responseDeliveries.mailKey} end` })
    .from(responseDeliveries).leftJoin(mailJobs, eq(mailJobs.key, responseDeliveries.mailKey)).where(eq(responseDeliveries.formId, formId))
    .orderBy(sql`case when ${responseDeliveries.status} in ('pending','failed','queued','uncertain','rejected') then 0 else 1 end`, desc(responseDeliveries.updatedAt)).limit(40);
}

const alertDetails: Partial<Record<MailJobState, string>> = {
  queued: "Neander queued this alert. The mail provider has not confirmed acceptance.",
  uncertain: "Mail acceptance is unconfirmed. Neander may try again, which can result in two copies.",
  rejected: "The mail provider rejected this alert. Fix the issue before choosing Retry delivery.",
  expired: "The send window closed. You can still open the saved response.",
  conflict: "The mail service reported a conflicting request. Neander Form Builder will not submit it again.",
  unconfirmed: "Neander Form Builder could not confirm that Neander saved this request. Check its status before trying again.",
};

const cancellationDetails: Partial<Record<MailJobState, string>> = {
  queued: "Neander still reports this alert as queued. Check send status to try cancellation again.",
  unconfirmed: "Neander Form Builder could not confirm cancellation or that Neander saved this alert. Check send status again.",
  rejected: "The mail provider rejected this alert. Neander Form Builder won’t retry it after opt-out.",
};

function alertOutcome(state: MailJobState, cancelling = false) {
  const status: DeliveryStatus = state === "conflict" || state === "unconfirmed" ? "uncertain" : state;
  const detail = (cancelling ? cancellationDetails[state] : undefined) ?? alertDetails[state] ?? null;
  return { status, detail, updatedAt: new Date() };
}

function alertRecord(formId: string, responseId: string) {
  return and(eq(responseDeliveries.formId, formId), eq(responseDeliveries.responseId, responseId),
    eq(responseDeliveries.kind, "alert"));
}

async function reconcileAlertCancellation(tx: FoldTransaction, formId: string, responseId: string) {
  const record = alertRecord(formId, responseId);
  const [row] = await tx.select({ key: responseDeliveries.mailKey }).from(responseDeliveries)
    .where(and(record, eq(responseDeliveries.cancelRequested, true),
      inArray(responseDeliveries.status, ["queued", "uncertain"]))).for("update");
  if (!row?.key) return null;
  const job = await cancelAlertMail(tx, row.key, responseId);
  if (!job) return null;
  const outcome = alertOutcome(job.state, true);
  await tx.update(responseDeliveries).set(outcome).where(record);
  return outcome.status;
}

export async function cancelRequestedAlerts(formId: string, rows: { responseId: string }[]) {
  for (let index = 0; index < rows.length; index += 5) {
    await Promise.all(rows.slice(index, index + 5).map(async ({ responseId }) => {
      try { await getDb().transaction(tx => reconcileAlertCancellation(tx, formId, responseId)); }
      catch { console.error("A Fold alert cancellation remains unresolved."); }
    }));
  }
}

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
      detail = "This response was collected while the selected columns were unavailable. Its answers remain in Neander Form Builder.";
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
  const db = getDb(), record = alertRecord(formId, responseId);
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
    if (row.delivery.cancelRequested) return { cancel: true } as const;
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
  if ("cancel" in claim) return db.transaction(tx => reconcileAlertCancellation(tx, formId, responseId));
  return db.transaction(async tx => {
    const email = await settingsOwner(tx);
    const [current] = await tx.select({ key: responseDeliveries.mailKey, cancelRequested: responseDeliveries.cancelRequested })
      .from(responseDeliveries).where(record);
    if (current?.key !== claim.key) return null;
    if (current.cancelRequested) return reconcileAlertCancellation(tx, formId, responseId);
    const job = await storedMail(tx, claim.key);
    if (!job) return null;
    const canSubmit = Boolean(email && job.recipient.toLowerCase() === email.toLowerCase());
    const observed = await advanceMail(tx, claim.key, canSubmit, claim.firstAttempt);
    if (!observed) return null;
    const outcome = alertOutcome(observed.state);
    await tx.update(responseDeliveries).set(outcome).where(record);
    return outcome.status;
  });
}
