import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DeliveryKind, DeliveryStatus } from "../lib/response-delivery";
import { getDb, type FoldTransaction } from "./db";
import { forms, responseDeliveries, responseSettings, user, workspaces } from "./schema";
import { alertsEnabled, sendResponseAlert } from "./response-alerts";

async function currentOwnerEmail(db: FoldTransaction, workspaceId: string) {
  const [owner] = await db.select({ email: user.email }).from(workspaces)
    .innerJoin(user, eq(user.id, workspaces.ownerId)).where(eq(workspaces.id, workspaceId));
  return owner?.email ?? "";
}

export async function queueResponseDeliveries(db: FoldTransaction, form: typeof forms.$inferSelect, responseId: string) {
  const [settings] = await db.select().from(responseSettings).where(eq(responseSettings.formId, form.id));
  if (!settings || !alertsEnabled(settings.alert, await currentOwnerEmail(db, form.workspaceId))) return [];
  await db.insert(responseDeliveries).values({ responseId, formId: form.id, kind: "alert" });
  return ["alert"] as const;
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

export async function dispatchDelivery(formId: string, responseId: string, kind: DeliveryKind): Promise<DeliveryStatus | null> {
  if (kind !== "alert") return null;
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
