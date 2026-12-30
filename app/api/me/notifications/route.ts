import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/server/db";
import { draftTitle } from "@/server/forms-api";
import { ensureWorkspace, requireOwner } from "@/server/owner";
import { endpoint, json } from "@/server/http";
import { alertConfiguration, alertsEnabled } from "@/server/response-alerts";
import { forms, responseSettings } from "@/server/schema";

/** Which of the active forms email the owner about new responses. The switch itself is the one of the form. */
export function GET(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    const workspace = await ensureWorkspace(owner.id);
    const rows = await getDb().select({ id: forms.id, title: draftTitle, alert: responseSettings.alert }).from(forms)
      .leftJoin(responseSettings, eq(responseSettings.formId, forms.id))
      .where(and(eq(forms.workspaceId, workspace.id), eq(forms.archived, false)))
      .orderBy(sql`lower(${draftTitle})`, forms.id);
    return json({
      configured: alertConfiguration().configured, address: owner.email.toLowerCase(),
      forms: rows.map(({ id, title, alert }) => ({ id, title, enabled: alertsEnabled(alert ?? {}, owner.email) })),
    });
  });
}
