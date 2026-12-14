import { after } from "next/server.js";
import { and, eq } from "drizzle-orm";
import { isRecord, validId } from "@/lib/form-schema";
import { getDb } from "@/server/db";
import { dispatchDelivery, publishedSchemaRevision, recordPublicResponse } from "@/server/response-delivery";
import { forms } from "@/server/schema";
import { managedSheetsAccess } from "@/server/google-sheets";
import { endpoint, HttpError, json, readJson } from "@/server/http";

type Context = { params: Promise<{ id: string }> };

export function GET(_request: Request, context: Context) {
  return endpoint(async () => {
    const { id } = await context.params;
    if (!validId(id)) throw new HttpError(404, "This form is not accepting responses.");
    const [form] = await getDb().select({ schema: forms.published }).from(forms).where(and(eq(forms.id, id), eq(forms.isPublished, true), eq(forms.archived, false)));
    if (!form?.schema) throw new HttpError(404, "This form is not accepting responses.");
    return json({ ...form.schema, revision: publishedSchemaRevision(form.schema) });
  });
}

export function POST(request: Request, context: Context) {
  return endpoint(async () => {
    const { id } = await context.params;
    if (!validId(id)) throw new HttpError(404, "This form is not accepting responses.");
    const body = await readJson(request);
    if (!isRecord(body) || Object.keys(body).some((key) => key !== "answers" && key !== "revision")) throw new HttpError(400, "Supply only answers and the form revision.");
    const sheetsAccess = managedSheetsAccess();
    const { responseId, kinds } = await recordPublicResponse(id, body.answers, body.revision, sheetsAccess);
    if (kinds.length) after(async () => {
      for (const kind of kinds) {
        try { await dispatchDelivery(id, responseId, kind, sheetsAccess); }
        catch { console.error("A Fold response delivery remains pending."); }
      }
    });
    return json({ success: true }, 201);
  });
}
