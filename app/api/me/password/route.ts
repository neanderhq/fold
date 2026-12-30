import { isRecord } from "@/lib/form-schema";
import { changePassword } from "@/server/auth";
import { requireOwner } from "@/server/owner";
import { endpoint, HttpError, readJson, requireOrigin } from "@/server/http";
import { recoveryRateStorage } from "@/server/recovery-rate-limit";

export function POST(request: Request) {
  return endpoint(async () => {
    const owner = await requireOwner(request);
    requireOrigin(request);
    const body = await readJson(request);
    const { current, next } = isRecord(body) ? body : {};
    if (typeof current !== "string" || !current || current.length > 128) throw new HttpError(400, "Enter your current password.");
    if (typeof next !== "string" || next.length < 10 || next.length > 128) throw new HttpError(400, "Use 10–128 characters for your new password.");
    if (next === current) throw new HttpError(400, "Choose a password that is different from the current one.");
    const rate = await recoveryRateStorage.consume(`auth:change-password:${owner.id}`, { window: 15 * 60, max: 10 });
    if (!rate.allowed) throw new HttpError(429, "Too many tries. Wait 15 minutes and try again.");
    return changePassword(owner, current, next);
  });
}
