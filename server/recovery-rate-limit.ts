import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import { getDb, type FoldTransaction } from "./db";
import { HttpError } from "./http";

const limiterPrefix = "fold-rate:";
const authWindow = 60;
const authDeploymentMax = 600;
const authCallerMax = 30;
const pruneBatchSize = 2048;

export async function consumeRateLimit(key: string, rule: { window: number; max: number },
  db: Pick<FoldTransaction, "execute"> = getDb()) {
  const result = await incrementCounter(key, rule, db);
  return { allowed: result.allowed, retryAfter: result.retryAfter };
}

async function incrementCounter(key: string, rule: { window: number; max: number }, db: Pick<FoldTransaction, "execute">) {
  const identifier = limiterPrefix + createHash("sha256").update(key).digest("hex");
  const { rows } = await db.execute<{ count: number; retry_after: number }>(sql`
      INSERT INTO verification (id, identifier, value, expires_at)
      VALUES (${identifier}, ${identifier}, '1', timezone('UTC', CURRENT_TIMESTAMP) + ${rule.window} * INTERVAL '1 second')
      ON CONFLICT (id) DO UPDATE SET
        value = CASE WHEN verification.expires_at <= timezone('UTC', CURRENT_TIMESTAMP) THEN '1'
          ELSE (LEAST(verification.value::integer, ${rule.max}) + 1)::text END,
        expires_at = CASE WHEN verification.expires_at <= timezone('UTC', CURRENT_TIMESTAMP)
          THEN timezone('UTC', CURRENT_TIMESTAMP) + ${rule.window} * INTERVAL '1 second' ELSE verification.expires_at END,
        updated_at = timezone('UTC', CURRENT_TIMESTAMP)
      RETURNING value::integer AS count,
        GREATEST(1, CEIL(EXTRACT(EPOCH FROM expires_at - timezone('UTC', CURRENT_TIMESTAMP))))::integer AS retry_after
  `);
  const { count, retry_after: retryAfter } = rows[0];
  const allowed = count <= rule.max;
  return { count, allowed, retryAfter: allowed ? null : retryAfter };
}

function authCaller(headers: Headers) {
  // Use the nearest forwarded hop, as in recovery. The deployment limit also
  // applies when the forwarded address is absent or changes between requests.
  const address = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().split("%", 1)[0] ?? "";
  const version = isIP(address);
  if (version === 6) return new URL(`http://[${address}]`).hostname;
  return version === 4 ? address : "unknown";
}

export async function enforceAuthRateLimit(action: "sign-in/email" | "sign-up/email", email: string, headers: Headers) {
  const configured = Number(process.env.FOLD_AUTH_REQUESTS_PER_MINUTE);
  const max = Number.isSafeInteger(configured) && configured > 0 && configured <= authDeploymentMax
    ? configured : authDeploymentMax;
  const callerKey = `auth:caller:${authCaller(headers)}`;
  const limited = () => new HttpError(429, "Too many requests. Try again later.");

  const allowed = await getDb().transaction(async (db) => {
    // The shared counter serializes admission before either variable key can be allocated.
    const deployment = await incrementCounter("auth:deployment", { window: authWindow, max }, db);
    if (!deployment.allowed) return false;
    const caller = await consumeRateLimit(callerKey, { window: authWindow, max: authCallerMax }, db);
    // Roll back the deployment charge for a caller that has already reached its limit.
    if (!caller.allowed) throw limited();

    // Sweep once per deployment window. Skip rows being refreshed by other limiters.
    if (deployment.count === 1) {
      await db.execute(sql`
        WITH expired AS (
          SELECT id FROM verification
          WHERE expires_at <= timezone('UTC', CURRENT_TIMESTAMP)
            AND id = identifier AND id ~ ${`^${limiterPrefix}[0-9a-f]{64}$`}
          LIMIT ${pruneBatchSize} FOR UPDATE SKIP LOCKED
        )
        DELETE FROM verification USING expired WHERE verification.id = expired.id
      `);
    }
    return (await consumeRateLimit(`auth:${action}:${email}`, { window: authWindow, max: 10 }, db)).allowed;
  });
  if (!allowed) throw limited();
}

export const recoveryRateStorage = { consume: consumeRateLimit };
