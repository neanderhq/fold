import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { InputError, isRecord, parseSchema, parseUnfinished, validId, type FormSchema } from "@/lib/form-schema";
import { starterDraft } from "@/lib/form-starters";
import { copyLogos, saveLogo, withCopiedLogo } from "./form-logos";
import { deliverySettingsApi } from "./delivery-settings";
import { managedSheetsAccess } from "./google-sheets";
import { responseSummaries } from "./response-summary";
import { exportResponses } from "./response-export";
import { listResponses } from "./response-list";
import { responseColumns } from "./response-columns";
import { formResponses, responseFilters, responseIds, validTimeZone } from "./response-filters";
import { getDb } from "./db";
import { forms, responses } from "./schema";
import { ensureWorkspace, requireOwner } from "./owner";
import { endpoint, HttpError, json, readJson, requireOrigin } from "./http";

const formPageSize = 20;

// The name the owner sees: what they typed last, also while a question is still incomplete.
export const draftTitle = sql<string>`coalesce(nullif(btrim(${forms.unfinished}->>'title'), ''), ${forms.draft}->>'title')`;
const unpublishedChanges = sql<boolean>`(${forms.isPublished} and (${forms.unfinished} is not null or ${forms.published} is distinct from ${forms.draft}))`;

export async function countForms(db: Pick<ReturnType<typeof getDb>, "select">, workspaceId: string) {
  const [counts] = await db.select({
    active: sql<number>`count(*) filter (where not ${forms.archived})`.mapWith(Number),
    archived: sql<number>`count(*) filter (where ${forms.archived})`.mapWith(Number),
  }).from(forms).where(eq(forms.workspaceId, workspaceId));
  return counts;
}

function searchForms(url: URL) {
  const query = (url.searchParams.get("q") ?? "").trim();
  if (query.length > 200) throw new HttpError(400, "Search is too long.");
  const states = (url.searchParams.get("state") ?? "").split(",").filter(Boolean);
  const byState: Record<string, ReturnType<typeof sql>> = {
    draft: sql`not ${forms.isPublished}`,
    published: sql`(${forms.isPublished} and not ${unpublishedChanges})`,
    changes: sql`${unpublishedChanges}`,
  };
  if (states.some(state => !Object.hasOwn(byState, state))) throw new HttpError(400, "Invalid form status.");
  return and(
    query ? sql`(${draftTitle} ilike ${`%${query.replace(/[\\%_]/g, "\\$&")}%`} or ${forms.draft}->>'description' ilike ${`%${query.replace(/[\\%_]/g, "\\$&")}%`})` : undefined,
    states.length ? sql`(${sql.join(states.map(state => byState[state]), sql` or `)})` : undefined,
  );
}

async function listWorkspaceForms(db: ReturnType<typeof getDb>, workspaceId: string, url: URL) {
  const status = url.searchParams.get("status");
  const after = url.searchParams.get("after");
  if (status !== null && status !== "active" && status !== "archived") throw new HttpError(400, "Invalid form status.");
  if (after !== null && !validId(after)) throw new HttpError(400, "Invalid form cursor.");

  const cursor = alias(forms, "cursor_form");
  // Compare in PostgreSQL to retain the full timestamp precision at page boundaries.
  const boundary = after === null ? undefined : db.select({ updatedAt: cursor.updatedAt, id: cursor.id }).from(cursor)
    .where(and(eq(cursor.id, after), eq(cursor.workspaceId, workspaceId), status === null ? undefined : eq(cursor.archived, status === "archived")));
  const continuation = boundary && sql`(${forms.updatedAt}, ${forms.id}) < (${boundary})`;
  // The app shows numbered pages, so a reload stays where it was. "after" remains for callers that walk the whole list.
  const number = Number(url.searchParams.get("page") ?? 1);
  if (!Number.isInteger(number) || number < 1 || number > 1_000_000) throw new HttpError(400, "Invalid page.");
  const matching = and(eq(forms.workspaceId, workspaceId), status === null ? undefined : eq(forms.archived, status === "archived"), searchForms(url));
  const [{ total }] = await db.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(forms).where(matching);
  const page = db.select({ id: forms.id, updatedAt: forms.updatedAt }).from(forms)
    .where(and(matching, continuation))
    .orderBy(desc(forms.updatedAt), desc(forms.id)).limit(formPageSize + 1).offset(after === null ? (number - 1) * formPageSize : 0).as("form_page");

  const records = await db.select({
    id: forms.id,
    title: draftTitle,
    publicTitle: sql<string | null>`case when ${forms.isPublished} then ${forms.published}->>'title' end`,
    description: sql<string | null>`${forms.draft}->>'description'`,
    hasChanges: unpublishedChanges,
    isPublished: forms.isPublished,
    archived: forms.archived,
    createdAt: forms.createdAt,
    updatedAt: forms.updatedAt,
    responseCount: sql<number>`(select count(*) from ${responses} where ${responses.formId} = ${forms.id})`.mapWith(Number),
  }).from(page).innerJoin(forms, eq(forms.id, page.id)).orderBy(desc(page.updatedAt), desc(page.id));

  const hasMore = records.length > formPageSize;
  if (hasMore) records.pop();
  return { records, nextCursor: hasMore ? records[formPageSize - 1].id : null, total, page: number, pageSize: formPageSize, counts: await countForms(db, workspaceId) };
}

export function formsApi(request: Request, path: string[], sheetsAccess = managedSheetsAccess()) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    if (request.method !== "GET") requireOrigin(request);
    const workspace = await ensureWorkspace(owner.id);
    const db = getDb();
    if (path.length === 0) {
      if (request.method === "GET") {
        return json(await listWorkspaceForms(db, workspace.id, new URL(request.url)));
      }
      if (request.method !== "POST") throw new HttpError(405, "Method not allowed.");
      const body = await readJson(request);
      if (!isRecord(body) || Object.keys(body).some(key => key !== "starter") || (body.starter !== undefined && typeof body.starter !== "string")) throw new HttpError(400, "Supply only a starter form name.");
      const [form] = await db.insert(forms).values({ workspaceId: workspace.id, draft: starterDraft(body.starter as string | undefined) }).returning();
      return json(form, 201);
    }
    const [formId, action, responseId] = path;
    if (!validId(formId)) throw new HttpError(404, "Form not found.");
    if (action === "integrations" && path.length === 2) return deliverySettingsApi(request, owner, workspace.id, formId, sheetsAccess);
    const owned = and(eq(forms.id, formId), eq(forms.workspaceId, workspace.id));
    if (request.method === "GET") {
      const [form] = await db.select().from(forms).where(owned);
      if (!form) throw new HttpError(404, "Form not found.");
      if (path.length === 1) return json(form);
      if (action === "summary" && path.length === 2) return json(await responseSummaries(db, formResponses(formId, ...responseFilters(new URL(request.url)))));
      if ((action === "responses" && path.length <= 3) || (action === "export" && path.length === 2)) {
        if (responseId && !validId(responseId)) throw new HttpError(404, "Response not found.");
        const url = new URL(request.url);
        const filters = and(eq(responses.formId, formId), ...(responseId ? [eq(responses.id, responseId)] : responseFilters(url)));
        if (responseId) {
          const [record] = await db.select().from(responses).where(filters);
          if (!record) throw new HttpError(404, "Response not found.");
          return json(record);
        }
        if (action === "export") {
          const requestedBatch = url.searchParams.get("batch");
          const after = url.searchParams.get("after");
          const limit = Number(requestedBatch);
          if ((requestedBatch !== null && (!/^\d{1,3}$/.test(requestedBatch) || limit < 1 || limit > 100)) ||
              (after !== null && (requestedBatch === null || !validId(after)))) {
            throw new HttpError(400, "Use a batch size from 1 to 100 and a valid export cursor.");
          }
          const batch = requestedBatch === null ? undefined : { limit, after: after ?? undefined };
          const wanted = url.searchParams.get("headings");
          const zone = url.searchParams.get("tz") || "UTC";
          if (!validTimeZone(zone)) throw new HttpError(400, "Use a valid time zone.");
          const headings = wanted === "questions"
            ? { columns: await responseColumns(db, formId, form.published ?? form.draft), zone }
            : wanted === "readable" ? "readable" : "full-id";
          const includeAnswerStatus = url.searchParams.get("answerStatus") === "1";
          const { body, next } = await exportResponses(db, filters, batch, includeAnswerStatus, headings);
          const headers = new Headers({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="fold-${formId}.csv"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          if (next) {
            url.searchParams.set("after", next);
            headers.set("Link", `<${url.pathname}${url.search}>; rel="next"`);
          }
          return new Response(body, { headers });
        }
        const paged = url.searchParams.has("page");
        const page = Number(url.searchParams.get("page") ?? 1);
        if (!Number.isInteger(page) || page < 1 || page > 1000000) throw new HttpError(400, "Invalid page.");
        const list = await listResponses(db, filters, paged ? page : undefined);
        if (url.searchParams.get("columns") !== "1") return json(list);
        const [{ all }] = await db.select({ all: sql<number>`count(*)`.mapWith(Number) }).from(responses).where(eq(responses.formId, formId));
        return json({ ...list, all, columns: await responseColumns(db, formId, form.published ?? form.draft) });
      }
      throw new HttpError(404, "Not found.");
    }
    if (request.method === "DELETE") return deleteRecords(request, path, formId, owned);
    if (action === "logo" && path.length === 2 && request.method === "POST") return saveLogo(request, owned);
    const saving = path.length === 1 && request.method === "PATCH";
    const operation = path.length === 2 && request.method === "POST" && ["publish", "unpublish", "duplicate", "archive", "restore", "rename"].includes(action);
    if (!saving && !operation) throw new HttpError(405, "Method not allowed.");
    const body = await readJson(request);
    return db.transaction(async (transaction) => {
      const [form] = await transaction.select().from(forms).where(owned).for("update");
      if (!form) throw new HttpError(404, "Form not found.");
      if (!saving && action !== "rename") {
        if (action === "publish") {
          if (!isRecord(body) || Object.keys(body).some(key => key !== "expectedUpdatedAt") ||
              ("expectedUpdatedAt" in body && typeof body.expectedUpdatedAt !== "string")) {
            throw new HttpError(400, "Supply only the expected form update time.");
          }
          if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== form.updatedAt.toISOString()) {
            throw new HttpError(409, "This form has changed. Reload and review the latest draft before publishing.");
          }
        } else if (!isRecord(body) || Object.keys(body).length) {
          throw new HttpError(400, "No fields are accepted for this operation.");
        }
      }
      if (action === "duplicate") {
        const id = randomUUID(), draft = withCopiedLogo(form.draft, form.id, id), unfinished = form.unfinished && withCopiedLogo(form.unfinished, form.id, id);
        const [copy] = await transaction.insert(forms).values({ id, workspaceId: workspace.id, draft: { ...draft, title: `${form.draft.title.slice(0, 190)} (copy)` },
          unfinished: unfinished && { ...unfinished, title: `${(unfinished.title.trim() || form.draft.title).slice(0, 190)} (copy)` } }).returning();
        await copyLogos(transaction, form, id);
        return json(copy, 201);
      }
      if (action === "publish" && form.archived) throw new HttpError(409, "Restore this form before publishing.");
      if (action === "publish" && form.unfinished) throw new HttpError(409, "Finish the incomplete questions before publishing.", "UNFINISHED");
      let update: Partial<typeof forms.$inferInsert>;
      if (saving) {
        const { draft, expectedUpdatedAt, partial } = readDraft(body);
        // Two windows: the later one is told, and nothing is overwritten.
        if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== form.updatedAt.toISOString()) throw new HttpError(409, "This form was changed somewhere else.", "CHANGED_ELSEWHERE");
        update = partial ? completeDraft(draft, form.draft.question?.id) : { draft: parseSchema(draft, form.draft.question?.id), unfinished: null };
      }
      else if (action === "rename") {
        if (!isRecord(body) || Object.keys(body).some((key) => key !== "title")) throw new HttpError(400, "Supply only a title.");
        const draft = parseSchema({ ...form.draft, title: body.title });
        update = { draft, unfinished: form.unfinished && { ...form.unfinished, title: draft.title } };
      } else if (action === "publish") update = { published: parseSchema(form.draft), isPublished: true };
      else if (action === "archive") update = { archived: true, isPublished: false };
      else if (action === "restore") update = { archived: false, isPublished: false };
      else update = { isPublished: false };
      const [saved] = await transaction.update(forms).set({ ...update, updatedAt: new Date(Math.max(Date.now(), form.updatedAt.getTime() + 1)) }).where(owned).returning();
      return json(saved);
    });
  });
}

// The app sends { draft, expectedUpdatedAt }. A bare form is the older way and stays accepted.
function readDraft(body: unknown): { draft: unknown; expectedUpdatedAt?: string; partial: boolean } {
  if (!isRecord(body) || !("draft" in body)) return { draft: body, partial: false };
  if (Object.keys(body).some(key => key !== "draft" && key !== "expectedUpdatedAt") || typeof body.expectedUpdatedAt !== "string") throw new HttpError(400, "Send the draft and the version it is based on.");
  return { draft: body.draft, expectedUpdatedAt: body.expectedUpdatedAt, partial: true };
}

function completeDraft(value: unknown, questionId?: string): { draft?: FormSchema; unfinished: FormSchema | null } {
  try { return { draft: parseSchema(value, questionId), unfinished: null }; }
  catch (cause) { if (!(cause instanceof InputError)) throw cause; }
  return { unfinished: parseUnfinished(value) };
}

async function deleteRecords(request: Request, path: string[], formId: string, owned: ReturnType<typeof and>) {
  const [, action, responseId] = path;
  const several = action === "responses" && path.length === 2;
  const ids = several ? await readJson(request).then(body => responseIds(isRecord(body) ? body.ids : undefined)) : validId(responseId) ? [responseId] : null;
  return getDb().transaction(async transaction => {
    const [form] = await transaction.select({ archived: forms.archived }).from(forms).where(owned).for("update");
    if (!form) throw new HttpError(404, "Form not found.");
    if (path.length === 1) {
      if (!form.archived) throw new HttpError(409, "Archive this form before deleting it.");
      await transaction.delete(forms).where(owned);
      return json({ deleted: 1 });
    }
    if (action !== "responses" || path.length > 3 || !ids) throw new HttpError(404, "Not found.");
    const gone = await transaction.delete(responses).where(and(eq(responses.formId, formId), inArray(responses.id, ids))).returning({ id: responses.id });
    if (!several && !gone.length) throw new HttpError(404, "Response not found.");
    return json({ deleted: gone.length });
  });
}
