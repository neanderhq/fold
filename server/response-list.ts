import { count, desc, sql, type SQL } from "drizzle-orm";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxBytes = 16 * 1024 * 1024;
const pageSize = 20;

export function listResponses(db: ReturnType<typeof getDb>, filters: SQL | undefined, page?: number) {
  const limit = page === undefined ? 1000 : pageSize;
  const offset = page === undefined ? 0 : (page - 1) * pageSize;
  const order = [desc(responses.createdAt), desc(responses.id)];

  // Keep the byte check and record fetch on the same snapshot as submissions arrive.
  return db.transaction(async tx => {
    // Allow for IDs, timestamps, property names, and JSON array and page framing.
    const { rows: [size] } = await tx.execute<{ bytes: string }>(sql`
      select coalesce(sum(candidate.bytes), 0) + 128 as bytes
      from (
        select octet_length(${responses.schemaSnapshot}::text)::bigint + octet_length(${responses.answers}::text) + 256 as bytes
        from ${responses} where ${filters}
        order by ${sql.join(order, sql`, `)} limit ${limit} offset ${offset}
      ) as candidate
    `);
    if (Number(size.bytes) > maxBytes) {
      throw new HttpError(400, "This response list is too large. Narrow the date range or search filter.", "RESPONSE_LIST_SIZE");
    }

    const records = await tx.select().from(responses).where(filters).orderBy(...order).limit(limit).offset(offset);
    if (page === undefined) return records;
    const [total] = await tx.select({ count: count() }).from(responses).where(filters);
    return { records, total: total.count, page, pageSize };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
