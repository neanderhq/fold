import { and, desc, lt, sql, type SQL } from "drizzle-orm";
import { responseCsvRows, type CsvHeadings } from "../lib/response-csv";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxRows = 10_000;
const maxCells = 500_000;
const maxBytes = 16 * 1024 * 1024;
const sizeError = "This export is too large. Narrow the date range or search filter, or request a smaller CSV batch.";

export async function exportResponses(
  db: ReturnType<typeof getDb>,
  filters: SQL | undefined,
  batch?: { limit: number; after?: string },
  includeAnswerStatus = false,
  headings: CsvHeadings = "full-id",
) {
  const scope = batch?.after ? and(filters, lt(responses.id, batch.after)) : filters;
  const limit = batch?.limit ?? maxRows;
  const order = batch ? sql` order by ${responses.id} desc` : sql.empty();
  // Preflight and fetch must see the same responses even while submissions arrive.
  const { records, next } = await db.transaction(async tx => {
    const { rows: [totals] } = await tx.execute<{ count: number; bytes: string }>(sql`
      select count(*)::int as count, coalesce(sum(payload.bytes), 0) as bytes
      from (
        select octet_length(${responses.schemaSnapshot}::text)::bigint + octet_length(${responses.answers}::text) as bytes
        from ${responses} where ${scope}${order} limit ${batch ? limit : maxRows + 1}
      ) as payload
    `);
    if (totals.count > maxRows) throw new HttpError(400, "Narrow the date range to export at most 10,000 responses.", "EXPORT_SIZE");
    const payloadBytes = Number(totals.bytes);
    if (payloadBytes * 2 > maxBytes) throw new HttpError(400, sizeError, "EXPORT_SIZE");

    const { rows: [history] } = await tx.execute<{ columns: number }>(sql`
      select count(distinct (block->>'id', block->>'label'))::int as columns
      from (
        select ${responses.schemaSnapshot} as snapshot
        from ${responses} where ${scope}${order} limit ${limit}
      ) as matched
      cross join lateral jsonb_array_elements(coalesce(
        matched.snapshot->'blocks', jsonb_build_array(matched.snapshot->'question')
      )) as fields(block)
      where block->>'type' not in ('heading', 'description')
    `);
    const statusCells = includeAnswerStatus ? (totals.count + 1) * history.columns : 0;
    const cells = (totals.count + 1) * (history.columns + 3) + statusCells;
    // Allow for escaping, separators, fixed metadata, the header and the BOM.
    // Status columns repeat escaped headings and add a bounded label to each row.
    const statusBytes = includeAnswerStatus ? payloadBytes * 2 + statusCells * 32 : 0;
    const csvBytes = payloadBytes * 2 + cells * 8 + totals.count * 64 + 64 + statusBytes;
    if (cells > maxCells || csvBytes > maxBytes) throw new HttpError(400, sizeError, "EXPORT_SIZE");

    const sort = batch ? [desc(responses.id)] : [desc(responses.createdAt), desc(responses.id)];
    const records = await tx.select().from(responses).where(scope).orderBy(...sort).limit(limit);
    const last = records.at(-1)?.id;
    const [more] = batch && last && records.length === limit
      ? await tx.select({ id: responses.id }).from(responses).where(and(scope, lt(responses.id, last))).limit(1)
      : [];
    return { records, next: more ? last : undefined };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const rows = responseCsvRows(records.map(record => ({ ...record, createdAt: record.createdAt.toISOString() })), includeAnswerStatus, headings);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const row = rows.next();
      if (row.done) controller.close();
      else controller.enqueue(encoder.encode(row.value));
    },
  });
  return { body, next };
}
