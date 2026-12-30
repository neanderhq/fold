import { channel } from "node:diagnostics_channel";
import { authenticate, getSession, signOut } from "@/server/auth";
import { HttpError, endpoint, json, readJson, requireOrigin } from "@/server/http";
import { confirmRecovery, recoveryConfiguration, requestRecovery, RESET_CONFIRMATION } from "@/server/password-recovery";
import { recoveryRateStorage } from "@/server/recovery-rate-limit";
import { mailAnswers } from "@/server/managed-email";
import { isRecord } from "@/lib/form-schema";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const recoveryCompleted = channel("fold:recovery:completed");

export function GET(request: Request) {
  return endpoint(async () => {
    if (!new URL(request.url).pathname.endsWith("/get-session")) throw new HttpError(404, "Not found.");
    const active = await getSession(request.headers);
    return json(active ? { user: active.user } : null);
  });
}

export function POST(request: Request) {
  return endpoint(async () => {
    requireOrigin(request);
    const action = new URL(request.url).pathname.replace("/api/auth/", "");
    if (action === "sign-out") return signOut(request.headers);
    const body = await readJson(request);
    if (!isRecord(body)) throw new HttpError(400, "Enter valid account details.");
    if (action === "reset-password" || action === "request-password-reset") {
      if (!recoveryConfiguration(action === "reset-password" ? "redeem" : "request").enabled) {
        throw new HttpError(503, "Password recovery is currently unavailable.");
      }
      const caller = (request.headers.get("x-forwarded-for") ?? "local").split(",").at(-1)?.trim();
      const rate = await recoveryRateStorage.consume(`recovery:${action}:${caller}`, { window: 60, max: action === "reset-password" ? 10 : 3 });
      if (!rate.allowed) throw new HttpError(429, "Too many requests. Try again later.");
      if (action === "reset-password") {
        await confirmRecovery(body.token, body.newPassword);
        return json({ status: true });
      }
    }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (email.length > 254 || !emailPattern.test(email)) throw new HttpError(400, "Enter a valid email address.");
    if (action === "request-password-reset") {
      const rate = await recoveryRateStorage.consume(`recovery-email:${email}`, { window: 15 * 60, max: 3 });
      if (!rate.allowed) throw new HttpError(429, "Too many requests. Try again later.");
      // Asked before looking up the address, so the answer is the same whether an account exists or not.
      if (!await mailAnswers()) throw new HttpError(503, "Email can’t be sent right now. Please try again in a few minutes.");
      // Finish the managed mail submission while the Cloud Run request is active.
      let failed = false;
      try { await requestRecovery(email); }
      catch {
        failed = true;
        console.error("Fold managed recovery could not send");
      } finally {
        if (recoveryCompleted.hasSubscribers) recoveryCompleted.publish({ failed });
      }
      return json({ status: true, message: RESET_CONFIRMATION });
    }
    if (action !== "sign-up/email" && action !== "sign-in/email") throw new HttpError(404, "Not found.");
    const password = body.password;
    if (typeof password !== "string" || password.length < 10 || password.length > 128) throw new HttpError(400, "Use 10–128 characters for your password.");
    const name = action === "sign-up/email" && typeof body.name === "string" ? body.name.trim() : null;
    if (action === "sign-up/email" && (!name || name.length > 100)) throw new HttpError(400, "Your name is required (maximum 100 characters).");
    const rate = await recoveryRateStorage.consume(`auth:${action}:${email}`, { window: 60, max: 10 });
    if (!rate.allowed) throw new HttpError(429, "Too many requests. Try again later.");
    return authenticate(email, password, name);
  });
}
