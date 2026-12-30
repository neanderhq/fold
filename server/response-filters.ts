import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { validId } from "../lib/form-schema";
import { HttpError } from "./http";
import { responses } from "./schema";

export function validTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}

const likePattern = (query: string) => `%${query.replace(/[\\%_]/g, "\\$&")}%`;

/** Search, days and chosen answers, shared by the table, the summary and the export. */
export function responseFilters(url: URL): SQL[] {
  const params = url.searchParams, conditions: SQL[] = [];
  const query = (params.get("q") ?? "").trim();
  if (query.length > 200) throw new HttpError(400, "Search is too long.");
  // Only what people answered. The questions are the same on every response, so they would match all of them.
  if (query) conditions.push(sql`exists (
    select 1 from jsonb_path_query(${responses.answers}, 'lax $.*[*]') as said(value)
    where jsonb_typeof(said.value) in ('string', 'number') and said.value #>> '{}' ilike ${likePattern(query)}
  )`);

  const zone = params.get("tz") || "UTC";
  if (!validTimeZone(zone)) throw new HttpError(400, "Use a valid time zone.");
  const [from, to] = (["from", "to"] as const).map(name => {
    const value = params.get(name);
    if (!value) return null;
    const parsed = new Date(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, "Use valid YYYY-MM-DD dates.");
    return value;
  });
  if (from && to && from > to) throw new HttpError(400, "Start date must not follow end date.");
  // A day starts and ends where the person reads the dates, also when the clocks change.
  if (from) conditions.push(sql`${responses.createdAt} >= (${from}::date::timestamp at time zone ${zone})`);
  if (to) conditions.push(sql`${responses.createdAt} < ((${to}::date + 1)::timestamp at time zone ${zone})`);

  // choice=<question id>:<option>. Several options of one question mean any of them.
  const chosen = new Map<string, string[]>();
  for (const entry of params.getAll("choice")) {
    const id = entry.slice(0, 36), option = entry.slice(37);
    if (!validId(id) || entry[36] !== ":" || !option || option.length > 200) throw new HttpError(400, "Invalid answer filter.");
    chosen.set(id, [...(chosen.get(id) ?? []), option]);
  }
  if (chosen.size > 50 || params.getAll("choice").length > 200) throw new HttpError(400, "Choose fewer answers to filter by.");
  for (const [id, options] of chosen) {
    conditions.push(sql`(${sql.join(options.map(option => sql`${responses.answers} -> ${id}::text @> to_jsonb(${option}::text)`), sql` or `)})`);
  }

  const ids = params.get("ids");
  if (ids !== null) conditions.push(inArray(responses.id, responseIds(ids.split(","))));
  return conditions;
}

export function responseIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200 || !value.every(validId)) throw new HttpError(400, "Choose 1 to 200 responses.");
  return value;
}

export const formResponses = (formId: string, ...conditions: SQL[]) => and(eq(responses.formId, formId), ...conditions);
