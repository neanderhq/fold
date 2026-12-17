import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Compute, ExternalAccountClient, IdTokenClient, Impersonated } from "google-auth-library";
import { resolveAuthBaseURL } from "./auth-base-url";

const accountLinkPath = "/cloud/auth/account-link";
const identityScope = "https://www.googleapis.com/auth/cloud-platform";
const transportOptions = { timeout: 10_000, retryConfig: { retry: 0 } };
export const resetCodePattern = /^[A-Za-z0-9_-]{10,512}$/;
const unavailable = () => new Error("Managed password reset issuance is unavailable.");

export function accountLinkEndpoint() {
  try {
    const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
    if (mode !== undefined && mode !== "google-id-token" && mode !== "app-pass") return null;
    const url = new URL(process.env.NEANDER_AUTH_ACCOUNT_LINK_URL ?? "");
    if (url.pathname !== accountLinkPath || url.username || url.password || url.search || url.hash) return null;
    if (mode === "app-pass") {
      const runtime = process.env.NEANDER_PUBLISHED_RUNTIME_URL;
      return runtime && url.protocol === "https:" && url.href === runtime + accountLinkPath ? url : null;
    }
    const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const localFixture = emulator && /^(127\.0\.0\.1|localhost|host\.docker\.internal):\d+$/.test(emulator) &&
      ["127.0.0.1", "localhost"].includes(new URL(resolveAuthBaseURL() ?? "https://invalid").hostname) &&
      url.protocol === "http:" && Boolean(url.port) &&
      ["127.0.0.1", "localhost", "host.docker.internal"].includes(url.hostname);
    if (url.protocol === "https:" || localFixture) return url;
  } catch { /* An invalid or missing binding cannot issue codes. */ }
  return null;
}

async function startingKeyAuthorization() {
  const path = process.env.NEANDER_STARTING_KEY_FILE;
  if (!path) throw unavailable();
  const key = (await readFile(path, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw unavailable();
  return `Bearer ${key}`;
}

async function createClient(audience: string) {
  const adc = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!adc || process.env.K_SERVICE) {
    return new IdTokenClient({ targetAudience: audience, idTokenProvider: new Compute() });
  }

  // Preview ADC normally impersonates the attached identity for access tokens.
  // For an ID token, use the federated source and the same recorded principal.
  const { service_account_impersonation_url: impersonation, service_account_impersonation: _,
    ...descriptor } = JSON.parse(await readFile(adc, "utf8"));
  const principal = typeof impersonation === "string" && impersonation.match(
    /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/([a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com):generateAccessToken$/,
  )?.[1];
  if (!principal || descriptor.type !== "external_account" || descriptor.token_url !== "https://sts.googleapis.com/v1/token" ||
      typeof descriptor.credential_source?.executable?.command !== "string") throw unavailable();
  const sourceClient = ExternalAccountClient.fromJSON({
    ...descriptor, scopes: [identityScope], transporterOptions: transportOptions,
  });
  if (!sourceClient) throw unavailable();
  const account = new Impersonated({
    sourceClient, targetPrincipal: principal, targetScopes: [identityScope],
    delegates: [], transporterOptions: transportOptions,
  });
  return new IdTokenClient({ targetAudience: audience, idTokenProvider: account });
}

type Workload = { audience: string; client: Promise<IdTokenClient>; pending?: Promise<string> };
let workload: Workload | undefined;

function workloadAuthorization(audience: string) {
  if (workload?.audience !== audience) {
    const current = { audience, client: createClient(audience) };
    workload = current;
    void current.client.catch(() => { if (workload === current) workload = undefined; });
  }
  const current = workload;
  if (current.pending) return current.pending;
  const attempt = Promise.withResolvers<string>();
  current.pending = attempt.promise;
  // Keep a single SDK request in flight even if STS or metadata exceeds the caller deadline.
  const deadline = setTimeout(() => attempt.reject(unavailable()), 12_000);
  deadline.unref();
  void current.client.then(async client => {
    const authorization = (await client.getRequestHeaders()).get("authorization");
    if (!authorization) throw unavailable();
    return authorization;
  }).then(attempt.resolve, attempt.reject).finally(() => {
    clearTimeout(deadline);
    current.pending = undefined;
  });
  return attempt.promise;
}

export async function requestResetCode(email: string) {
  try {
    const previewHelper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
    if (mode === undefined && previewHelper) {
      const { requestPreviewAccountLink } = createRequire(previewHelper)(previewHelper) as {
        requestPreviewAccountLink(purpose: "verify" | "reset", email: string): Promise<string | null>;
      };
      const code = await requestPreviewAccountLink("reset", email);
      if (code === null || (typeof code === "string" && resetCodePattern.test(code))) return code;
      throw unavailable();
    }
    const url = accountLinkEndpoint();
    if (!url) throw unavailable();
    const authorization = mode === "app-pass" ? await startingKeyAuthorization() : await workloadAuthorization(url.href);
    const response = await fetch(url, {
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
