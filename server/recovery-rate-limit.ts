import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type FoldTransaction } from "./db";

export async function consumeRateLimit(key: string, rule: { window: number; max: number; expiresAt?: string },
  db: Pick<FoldTransaction, "execute"> = getDb()) {
  const identifier = `fold-rate:${createHash("sha256").update(key).digest("hex")}`;
  const { rows: [rate] } = await db.execute<{ count: number; retry_after: number; expires_at: string }>(sql`
      INSERT INTO verification (id, identifier, value, expires_at)
      VALUES (${identifier}, ${identifier}, '1',
        COALESCE(${rule.expiresAt ?? null}::timestamp, timezone('UTC', CURRENT_TIMESTAMP) + ${rule.window} * INTERVAL '1 second'))
      ON CONFLICT (id) DO UPDATE SET
        value = CASE WHEN verification.expires_at <= timezone('UTC', CURRENT_TIMESTAMP) THEN '1'
          ELSE (LEAST(verification.value::integer, ${rule.max}) + 1)::text END,
        expires_at = CASE WHEN verification.expires_at <= timezone('UTC', CURRENT_TIMESTAMP)
          THEN EXCLUDED.expires_at ELSE verification.expires_at END,
        updated_at = timezone('UTC', CURRENT_TIMESTAMP)
      RETURNING value::integer AS count, expires_at::text AS expires_at,
        GREATEST(1, CEIL(EXTRACT(EPOCH FROM expires_at - timezone('UTC', CURRENT_TIMESTAMP))))::integer AS retry_after
  `);
  const allowed = rate.count <= rule.max;
  return { allowed, retryAfter: allowed ? null : rate.retry_after, count: rate.count, expiresAt: rate.expires_at };
}

export const recoveryRateStorage = { consume: consumeRateLimit };
