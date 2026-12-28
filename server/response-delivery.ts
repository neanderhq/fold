import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { and, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { parseAnswers, type FormSchema } from "../lib/form-schema";
import type { DeliveryKind, DeliveryStatus } from "../lib/response-delivery";
import { getDb, type FoldTransaction } from "./db";
import { forms, mailJobs, responseDeliveries, responses, responseSettings, user, workspaces } from "./schema";
import { mappingIssue, syncResponse, type SheetsAccess } from "./google-sheets";
import { HttpError } from "./http";
import { alertsEnabled, responseAlertMessage } from "./response-alerts";
import { observeAlertCancellation, observeMail, queueMail, retryRejectedMail, storedMail, type MailJobState } from "./mail-jobs";
import { mailConfigured, type StartMailSubmit } from "./managed-email";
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
  // A worker observing a known provider receipt cannot POST again. Fence
  // that worker immediately so cancellation can proceed even if it stopped.
  const observingReceipt = sql`not ${responseDeliveries.cancelRequested} and exists (
    select 1 from ${mailJobs} where ${mailJobs.key} = ${responseDeliveries.mailKey}
    and ${mailJobs.state} in ('queued', 'uncertain')
  )`;
  return db.update(responseDeliveries)
    .set({ cancelRequested: true, updatedAt: new Date(),
      alertClaimToken: sql`case when ${observingReceipt} then null else ${responseDeliveries.alertClaimToken} end`,
      alertClaimExpiresAt: sql`case when ${observingReceipt} then null else ${responseDeliveries.alertClaimExpiresAt} end`,
    })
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

export async function cancelRequestedAlerts(formId: string, rows: { responseId: string }[]) {
  if (!mailConfigured() || !rows.length) return;
  const db = getDb();
  let pending = rows.map(row => row.responseId);
  while (pending.length) {
    const candidates = await db.select({
      responseId: responseDeliveries.responseId, expiresAt: responseDeliveries.alertClaimExpiresAt,
    }).from(responseDeliveries).where(and(eq(responseDeliveries.formId, formId),
      eq(responseDeliveries.kind, "alert"), eq(responseDeliveries.cancelRequested, true),
      inArray(responseDeliveries.status, ["queued", "uncertain"]),
      sql`${responseDeliveries.responseId} = any(${sql.param(pending)}::uuid[])`));
    const now = Date.now();
    const ready: string[] = [];
    pending = [];
    let wait = 1000;
    for (const { responseId, expiresAt } of candidates) {
      const remaining = (expiresAt?.getTime() ?? 0) - now;
      if (remaining > 0) {
        pending.push(responseId);
        wait = Math.min(wait, remaining);
      } else {
        ready.push(responseId);
      }
    }
    // An unconfirmed send may still be in flight. Wait for its lease only
    // after processing ready cancellations, without holding a connection.
    if (!ready.length && pending.length) await delay(wait);
    for (let index = 0; index < ready.length; index += 5) {
      await Promise.all(ready.slice(index, index + 5).map(async responseId => {
        try { await dispatchAlert(formId, responseId, null, true); }
        catch { console.error("A Fold alert cancellation remains unresolved."); }
      }));
    }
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

async function alertRecipient(tx: FoldTransaction, formId: string) {
  const [settings] = await tx.select().from(responseSettings).where(eq(responseSettings.formId, formId)).for("update");
  const [form] = await tx.select({ workspaceId: forms.workspaceId }).from(forms).where(eq(forms.id, formId));
  if (!settings || !form) return null;
  const email = await currentOwnerEmail(tx, form.workspaceId);
  return alertsEnabled(settings.alert, email) ? email : null;
}

async function dispatchAlert(formId: string, responseId: string, retryKey: string | null,
  cancellationOnly: boolean): Promise<DeliveryStatus | null> {
  if (!mailConfigured()) return null;
  const db = getDb(), record = alertRecord(formId, responseId);
  const token = randomUUID();
  const claim = await db.transaction(async tx => {
    const email = await alertRecipient(tx, formId);
    const [row] = await tx.select({ delivery: responseDeliveries, createdAt: responses.createdAt }).from(responseDeliveries)
      .innerJoin(responses, eq(responses.id, responseDeliveries.responseId)).where(record).for("update", { of: responseDeliveries });
    // Historical direct sends have no managed key and must never enter this queue.
    const key = row?.delivery.mailKey;
    if (!key) return null;
    const { cancelRequested, status, alertClaimExpiresAt } = row.delivery;
    if (cancelRequested ? !["queued", "uncertain"].includes(status) :
      cancellationOnly || ["accepted", "expired", "cancelled", "delivered"].includes(status)) return null;
    if (alertClaimExpiresAt && alertClaimExpiresAt.getTime() > Date.now()) return { status };

    let job = await storedMail(tx, key);
    if (!job || job.responseId !== responseId) return null;
    const canSubmit = Boolean(email && job.recipient.toLowerCase() === email.toLowerCase());
    let firstAttempt = false;
    if (!cancelRequested && job.state === "rejected") {
      if (retryKey !== key || !canSubmit || Date.now() - row.createdAt.getTime() >= retryWindow) return null;
      const nextKey = "fold-response-alert-" + randomUUID();
      if (!await retryRejectedMail(tx, nextKey, job, new Date(Date.now() + mailWindow))) return null;
      job = await storedMail(tx, nextKey);
    }
    if (!cancelRequested && job.state === "pending") {
      if (!canSubmit) {
        await tx.update(responseDeliveries).set(alertOutcome("cancelled")).where(record);
        return null;
      }
      // Persist possible submission so a lost acknowledgement can be checked under the same key.
      await tx.update(mailJobs).set({ state: "unconfirmed" }).where(eq(mailJobs.key, job.key));
      job = { ...job, state: "unconfirmed" };
      firstAttempt = true;
    }
    // Serialize operations for this alert across app instances. An interrupted
    // worker's lease expires, leaving the original key available for reconciliation.
    await tx.update(responseDeliveries).set({
      alertClaimToken: token, alertClaimExpiresAt: new Date(Date.now() + 60_000), mailKey: job.key,
      ...(firstAttempt || cancelRequested ? alertOutcome(job.state, cancelRequested) : {}),
    }).where(record);
    return { job, firstAttempt, canSubmit, cancelling: cancelRequested };
  });
  if (!claim) return null;
  if ("status" in claim) return claim.status ?? null;

  const { job } = claim;
  const activeClaim = and(record, eq(responseDeliveries.mailKey, job.key), eq(responseDeliveries.alertClaimToken, token));
  const startSubmit: StartMailSubmit = start => {
    // A receipt lookup or credential lookup may have overlapped an opt-out.
    // Recheck at the POST boundary before handing the alert to managed mail.
    return db.transaction(async tx => {
      const email = await alertRecipient(tx, formId);
      if (!email || job.recipient.toLowerCase() !== email.toLowerCase() ||
          job.expiresAt.getTime() <= Date.now()) return;
      const [current] = await tx.select({ key: responseDeliveries.mailKey }).from(responseDeliveries)
        .where(and(activeClaim, eq(responseDeliveries.cancelRequested, false),
          gt(responseDeliveries.alertClaimExpiresAt, new Date())));
      if (current) return start();
    });
  };

  let update: Awaited<ReturnType<typeof observeMail>> = undefined;
  let result: { status: DeliveryStatus; cancelRequested: boolean } | undefined;
  try {
    update = claim.cancelling ? await observeAlertCancellation(job)
      : await observeMail(job, claim.canSubmit, claim.firstAttempt, startSubmit);
  } finally {
    result = await db.transaction(async tx => {
      const [current] = await tx.select({ cancelRequested: responseDeliveries.cancelRequested }).from(responseDeliveries)
        .where(activeClaim).for("update");
      if (!current) return;
      if (update) await tx.update(mailJobs).set(update).where(eq(mailJobs.key, job.key));
      const outcome = alertOutcome(update?.state ?? job.state, current.cancelRequested);
      await tx.update(responseDeliveries).set({
        ...outcome, alertClaimToken: null, alertClaimExpiresAt: null,
      }).where(activeClaim);
      return { status: outcome.status, cancelRequested: current.cancelRequested };
    });
    // Opt-out can commit while an operation is in flight. That operation owns
    // the handoff if the background cancellation saw its active lease.
    if (result?.cancelRequested && !claim.cancelling) {
      const status = await dispatchAlert(formId, responseId, null, true);
      if (status) result.status = status;
    }
  }
  return result?.status ?? null;
}

export async function dispatchDelivery(formId: string, responseId: string, kind: DeliveryKind,
  sheetsAccess: SheetsAccess | null, retryKey: string | null = null): Promise<DeliveryStatus | null> {
  if (kind === "sheets") return sheetsAccess ? dispatchSheet(formId, responseId, sheetsAccess) : null;
  return dispatchAlert(formId, responseId, retryKey, false);
}
