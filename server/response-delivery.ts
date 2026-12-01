import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { parseAnswers } from "../lib/form-schema";
import type { DeliveryKind, DeliveryStatus } from "../lib/response-delivery";
import { getDb, type FoldTransaction } from "./db";
import { forms, responseDeliveries, responses, responseSettings, user, workspaces } from "./schema";
import { mappingIssue, syncResponse, type SheetsAccess } from "./google-sheets";
import { HttpError } from "./http";
import { alertsEnabled, sendResponseAlert } from "./response-alerts";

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
    if (settings?.alert.enabled && alertsEnabled(settings.alert, await currentOwnerEmail(db, form.workspaceId))) kinds.push("alert");
    if (sheetsAccess && settings?.sheets.connection) kinds.push("sheets");
    if (kinds.length) await db.insert(responseDeliveries).values(kinds.map(kind => ({ formId, responseId: response.id, kind })));
    return { responseId: response.id, kinds };
  });
}

export function cancelDeliveries(db: FoldTransaction, formId: string, kind: DeliveryKind) {
  return db.update(responseDeliveries)
    .set({ status: "cancelled", detail: null, updatedAt: new Date() })
    .where(and(eq(responseDeliveries.formId, formId), eq(responseDeliveries.kind, kind),
      inArray(responseDeliveries.status, ["pending", "failed"])));
}

export function recentDeliveries(formId: string) {
  return getDb().select({ responseId: responseDeliveries.responseId, kind: responseDeliveries.kind,
    status: responseDeliveries.status, detail: responseDeliveries.detail, updatedAt: responseDeliveries.updatedAt })
    .from(responseDeliveries).where(eq(responseDeliveries.formId, formId))
    .orderBy(sql`case when ${responseDeliveries.status} in ('pending','failed','uncertain') then 0 else 1 end`, desc(responseDeliveries.updatedAt)).limit(40);
}

const uncertain = "Mail acceptance is unconfirmed. Check the inbox. Fold won’t resend this alert automatically.";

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

export async function dispatchDelivery(formId: string, responseId: string, kind: DeliveryKind, sheetsAccess: SheetsAccess | null): Promise<DeliveryStatus | null> {
  if (kind === "sheets") return sheetsAccess ? dispatchSheet(formId, responseId, sheetsAccess) : null;
  const db = getDb(), record = and(eq(responseDeliveries.formId, formId),
    eq(responseDeliveries.responseId, responseId), eq(responseDeliveries.kind, kind));
  const recipient = await db.transaction(async tx => {
    const [settings] = await tx.select().from(responseSettings).where(eq(responseSettings.formId, formId)).for("update");
    const [form] = await tx.select({ workspaceId: forms.workspaceId }).from(forms).where(eq(forms.id, formId));
    if (!settings || !form) return null;
    const email = await currentOwnerEmail(tx, form.workspaceId);
    if (!alertsEnabled(settings.alert, email)) {
      await cancelDeliveries(tx, formId, kind);
      return null;
    }
    // Commit the claim before the network call. A crash after provider acceptance
    // must not turn an unknown outcome back into a retryable pending job.
    const [claimed] = await tx.update(responseDeliveries)
      .set({ status: "uncertain", detail: uncertain, updatedAt: new Date() })
      .where(and(record, inArray(responseDeliveries.status, ["pending", "failed"]))).returning({ responseId: responseDeliveries.responseId });
    return claimed ? email : null;
  });
  if (!recipient) return null;
  const outcome = await sendResponseAlert(formId, responseId, recipient);
  if (outcome === "uncertain") return "uncertain";
  const update: { status: DeliveryStatus; detail: string | null } = outcome === "accepted"
    ? { status: "delivered", detail: null }
    : { status: "failed", detail: "The mail provider rejected this alert. Check the sender and retry." };
  // An opt-out that happened after the claim can only cancel definitive
  // rejections. Accepted or unknown sends must retain their recorded outcome.
  return db.transaction(async tx => {
    const [settings] = await tx.select().from(responseSettings).where(eq(responseSettings.formId, formId)).for("update");
    const result = outcome === "rejected" && (!settings || !alertsEnabled(settings.alert, recipient))
      ? { status: "cancelled" as const, detail: null } : update;
    await tx.update(responseDeliveries).set({ ...result, updatedAt: new Date() })
      .where(and(record, eq(responseDeliveries.status, "uncertain")));
    return result.status;
  });
}
