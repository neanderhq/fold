import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth as firebaseAuth } from "firebase-admin/auth";
import { resolveAuthBaseURL } from "./auth-base-url";
import { HttpError } from "./http";

function configuration() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  if (!projectId || !tenantId || !apiKey) throw new HttpError(503, "Managed sign-in is being prepared. Try again shortly.");
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulator && (!/^(127\.0\.0\.1|localhost|host\.docker\.internal):\d+$/.test(emulator) ||
    !["127.0.0.1", "localhost"].includes(new URL(resolveAuthBaseURL() ?? "https://invalid").hostname))) {
    throw new HttpError(503, "The auth emulator requires an isolated loopback app.");
  }
  return { projectId, tenantId, apiKey, emulator };
}

export function tenantAuth() {
  const { projectId, tenantId } = configuration();
  const app = getApps().find(app => app.name === "fold") ?? initializeApp({ projectId, credential: applicationDefault() }, "fold");
  return firebaseAuth(app).tenantManager().authForTenant(tenantId);
}

export async function identityRequest(action: "signUp" | "signInWithPassword" | "resetPassword", data: Record<string, string | boolean>) {
  const { apiKey, tenantId, emulator } = configuration();
  const endpoint = emulator
    ? `http://${emulator}/identitytoolkit.googleapis.com/v1/accounts:${action}`
    : `https://identitytoolkit.googleapis.com/v1/accounts:${action}`;
  let response: Response;
  try {
    response = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, tenantId }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new HttpError(503, "Managed sign-in could not connect. Try again shortly.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 429 || body?.error?.message === "TOO_MANY_ATTEMPTS_TRY_LATER") throw new HttpError(429, "Too many requests. Try again later.");
    if (response.status >= 500 || !body) throw new HttpError(503, "Managed sign-in is unavailable. Try again shortly.");
    if (action === "resetPassword") throw new HttpError(400, "This reset link is invalid, expired or already used.");
    if (action === "signUp" && body?.error?.message === "EMAIL_EXISTS") {
      throw new HttpError(409, "An account already exists. Log in instead.");
    }
    if (action === "signUp") throw new HttpError(503, "Managed account setup could not complete. Try again shortly.");
    throw new HttpError(401, "Email or password is incorrect. Check both and try again.");
  }
  return body;
}
