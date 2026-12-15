import { isIP } from "node:net";
import { getDb } from "./db";
import { HttpError } from "./http";
import { consumeRateLimit } from "./recovery-rate-limit";

const window = 60;
const ordinaryLimit = 10;
const reservedLimit = 5;
const callerLimit = 10;

function ingressCaller(headers: Headers) {
  // Enable only where every ingress strips and replaces this header with the client address.
  if (process.env.FOLD_TRUST_INGRESS_CALLER_IP !== "1") return null;
  const address = headers.get("x-fold-caller-ip");
  if (!address || address.includes("%")) return null;
  const version = isIP(address);
  if (version === 6) {
    const canonical = new URL(`http://[${address}]`).hostname;
    const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/.exec(canonical);
    if (!mapped) return canonical;
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return version === 4 ? address : null;
}

export async function admitSignIn(headers: Headers, email: string) {
  const caller = ingressCaller(headers);
  const accountKey = `auth:sign-in/email:${email}`;
  const throttled = () => new HttpError(429, "Too many requests. Try again later.");
  await getDb().transaction(async tx => {
    // Lock the account first. A denial rolls back every increment for this admission.
    const account = await consumeRateLimit(accountKey, { window, max: ordinaryLimit + reservedLimit }, tx);
    if (!account.allowed || (!caller && account.count > ordinaryLimit)) throw throttled();
    if (!caller) return;
    const callerKey = JSON.stringify([email, caller]);
    const attempts = await consumeRateLimit(`auth:sign-in:caller:${callerKey}`, { window, max: callerLimit }, tx);
    if (!attempts.allowed) throw throttled();
    if (account.count <= ordinaryLimit) return;
    // Ordinary attempts don't consume a caller's one reserve admission per account window.
    const reserve = await consumeRateLimit(`auth:sign-in:reserve:${callerKey}`, {
      window, max: 1, expiresAt: account.expiresAt,
    }, tx);
    if (!reserve.allowed) throw throttled();
  });
}
