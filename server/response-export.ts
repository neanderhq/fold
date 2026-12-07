import { desc, sql, type SQL } from "drizzle-orm";
import { responseCsvRows } from "../lib/response-csv";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxRows = 10_000;
const maxCells = 500_000;
const maxBytes = 16 * 1024 * 1024;
const sizeError = "This export is too large. Narrow the date range or search filter and try again.";

export async function exportResponses(db: ReturnType<typeof getDb>, filters: SQL | undefined) {
  // Preflight and fetch must see the same responses even while submissions arrive.
  const records = await db.transaction(async tx => {
    const { rows: [totals] } = await tx.execute<{ count: number; bytes: string }>(sql`
      select count(*)::int as count, coalesce(sum(payload.bytes), 0) as bytes
      from (
        select octet_length(${responses.schemaSnapshot}::text)::bigint + octet_length(${responses.answers}::text) as bytes
        from ${responses} where ${filters} limit ${maxRows + 1}
      ) as payload
    `);
    if (totals.count > maxRows) throw new HttpError(400, "Narrow the date range to export at most 10,000 responses.");
    const payloadBytes = Number(totals.bytes);
    if (payloadBytes * 2 > maxBytes) throw new HttpError(400, sizeError);

    const { rows: [history] } = await tx.execute<{ columns: number }>(sql`
      select count(distinct (block->>'id', block->>'label'))::int as columns
      from (
        select ${responses.schemaSnapshot} as snapshot
        from ${responses} where ${filters} limit ${maxRows}
      ) as matched
      cross join lateral jsonb_array_elements(coalesce(
        matched.snapshot->'blocks', jsonb_build_array(matched.snapshot->'question')
      )) as fields(block)
      where block->>'type' not in ('heading', 'description')
    `);
    const cells = (totals.count + 1) * (history.columns + 3);
    // Allow for escaping, separators, fixed metadata, the header and the BOM.
    const csvBytes = payloadBytes * 2 + cells * 8 + totals.count * 64 + 64;
    if (cells > maxCells || csvBytes > maxBytes) throw new HttpError(400, sizeError);

    return tx.select().from(responses).where(filters)
      .orderBy(desc(responses.createdAt), desc(responses.id)).limit(maxRows);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const rows = responseCsvRows(records.map(record => ({ ...record, createdAt: record.createdAt.toISOString() })));
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const row = rows.next();
      if (row.done) controller.close();
      else controller.enqueue(encoder.encode(row.value));
    },
  });
}
