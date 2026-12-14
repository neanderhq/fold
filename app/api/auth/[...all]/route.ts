import { isIP } from "node:net";
import { after } from "next/server.js";
import { authenticate, getSession, signOut } from "@/server/auth";
import { HttpError, endpoint, json, readJson, requireOrigin } from "@/server/http";
import { confirmRecovery, recoveryConfiguration, requestRecovery, RESET_CONFIRMATION } from "@/server/password-recovery";
import { recoveryRateStorage } from "@/server/recovery-rate-limit";
import { isRecord } from "@/lib/form-schema";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const authRate = { window: 60, max: 10 };

function signInCaller(headers: Headers) {
  // Cloud Run appends the address of its peer. Direct requests have no trusted forwarding header.
  if (!process.env.K_SERVICE) return null;
  const address = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (!address || address.includes("%")) return null;
  const version = isIP(address);
  if (version === 6) return new URL(`http://[${address}]`).hostname;
  return version === 4 ? address : null;
}

async function admitSignIn(headers: Headers, email: string) {
  const caller = signInCaller(headers);
  const attempts = caller ? await recoveryRateStorage.consume(`auth:sign-in:caller:${caller}:${email}`, authRate) : null;
  if (attempts && !attempts.allowed) throw new HttpError(429, "Too many requests. Try again later.");

  const account = await recoveryRateStorage.consume(`auth:sign-in/email:${email}`, authRate);
  if (account.allowed) return;

  // A fresh caller may use one of the account's reserved attempts.
  if (attempts?.count === 1) {
    const reserve = await recoveryRateStorage.consume(`auth:sign-in:reserve:${email}`, { ...authRate, max: 5 });
    if (reserve.allowed) return;
  }
  throw new HttpError(429, "Too many requests. Try again later.");
}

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
      after(async () => {
        try { await requestRecovery(email); }
        catch { console.error("Fold managed recovery could not send"); }
      });
      return json({ status: true, message: RESET_CONFIRMATION });
    }
    if (action !== "sign-up/email" && action !== "sign-in/email") throw new HttpError(404, "Not found.");
    const password = body.password;
    if (typeof password !== "string" || password.length < 10 || password.length > 128) throw new HttpError(400, "Use 10–128 characters for your password.");
    const name = action === "sign-up/email" && typeof body.name === "string" ? body.name.trim() : null;
    if (action === "sign-up/email" && (!name || name.length > 100)) throw new HttpError(400, "Your name is required (maximum 100 characters).");
    if (action === "sign-in/email") await admitSignIn(request.headers, email);
    else {
      const rate = await recoveryRateStorage.consume(`auth:${action}:${email}`, authRate);
      if (!rate.allowed) throw new HttpError(429, "Too many requests. Try again later.");
    }
    return authenticate(email, password, name);
  });
}
