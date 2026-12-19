import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";

const requireRuntime = createRequire("/run/secrets/package.json");
const accountLinkPath = "/cloud/auth/account-link";
export const resetCodePattern = /^[A-Za-z0-9_-]{10,512}$/;
const unavailable = () => new Error("Managed password reset issuance is unavailable.");

type ResetIssuer = { helper: string } | { url: URL };

function resetIssuer(): ResetIssuer | null {
  const endpoint = process.env.NEANDER_AUTH_ACCOUNT_LINK_URL;
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  if (endpoint === undefined && mode === undefined) {
    const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    return helper && isAbsolute(helper) ? { helper } : null;
  }
  if (mode !== "app-pass") return null;
  const url = URL.parse(endpoint ?? "");
  const origin = process.env.NEANDER_PUBLISHED_RUNTIME_URL;
  if (!url || url.protocol !== "https:" || origin !== url.origin ||
      url.href !== url.origin + accountLinkPath) return null;
  return { url };
}

export function canRequestResetCode() {
  return resetIssuer() !== null;
}

async function startingKeyAuthorization() {
  const path = process.env.NEANDER_STARTING_KEY_FILE;
  if (!path) throw unavailable();
  const key = (await readFile(path, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw unavailable();
  return `Bearer ${key}`;
}

export async function requestResetCode(email: string) {
  try {
    const issuer = resetIssuer();
    if (!issuer) throw unavailable();
    if ("helper" in issuer) {
      const { requestPreviewAccountLink } = requireRuntime(issuer.helper) as {
        requestPreviewAccountLink(purpose: "reset", email: string): Promise<string | null>;
      };
      const code = await requestPreviewAccountLink("reset", email);
      if (code === null || (typeof code === "string" && resetCodePattern.test(code))) return code;
      throw unavailable();
    }
    const authorization = await startingKeyAuthorization();
    const response = await fetch(issuer.url, {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "reset", email }), cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 200) {
      const reply = await response.json();
      if (reply?.status === "no_action") return null;
      if (reply?.status === "issued" && typeof reply.code === "string" && resetCodePattern.test(reply.code)) return reply.code;
    }
  } catch { /* Do not expose provider diagnostics, tokens or email addresses. */ }
  throw unavailable();
}
