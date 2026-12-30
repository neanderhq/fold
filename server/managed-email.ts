import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { Hash } from "@smithy/core/serde";
import { HttpRequest } from "@smithy/core/transport";
import { SignatureV4 } from "@smithy/signature-v4";
import { resolveAuthBaseURL } from "./auth-base-url";

export type MailMessage = { to: string; subject: string; text: string; html: string };
export type MailReceipt =
  | { status: "queued" | "expired" | "cancelled" }
  | { status: "accepted"; provider_message_id: string }
  | { status: "uncertain"; retry_at?: number }
  | { status: "rejected"; error_code: string };
type MailReply = MailReceipt | { status: "missing" } | { status: "conflict" } | { status: "unavailable" };

const credentials = defaultProvider();

function emailEndpoint() {
  const origin = resolveAuthBaseURL();
  if (!process.env.AWS_REGION || !process.env.FOLD_APP_SECRET || !origin) return null;
  try {
    const url = new URL(process.env.NEANDER_EMAIL_API_URL ?? "");
    const fixture = url.protocol === "http:" && Boolean(url.port) &&
      ["localhost", "127.0.0.1", "host.docker.internal"].includes(url.hostname) &&
      ["localhost", "127.0.0.1"].includes(new URL(origin).hostname);
    return (url.protocol === "https:" || fixture) && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch {
    return null;
  }
}

export const mailConfigured = () => Boolean(emailEndpoint());

export function parseMailReceipt(value: unknown): MailReceipt | null {
  if (!value || typeof value !== "object" || !("status" in value)) return null;
  switch (value.status) {
    case "queued":
    case "expired":
    case "cancelled":
      return { status: value.status };
    case "accepted":
      return "provider_message_id" in value && typeof value.provider_message_id === "string" && value.provider_message_id
        ? { status: value.status, provider_message_id: value.provider_message_id } : null;
    case "rejected":
      return "error_code" in value && typeof value.error_code === "string" && value.error_code
        ? { status: value.status, error_code: value.error_code } : null;
    case "uncertain":
      return "retry_at" in value
        ? typeof value.retry_at === "number" && Number.isSafeInteger(value.retry_at) && value.retry_at > 0
          ? { status: value.status, retry_at: value.retry_at } : null
        : { status: value.status };
    default:
      return null;
  }
}

type StartedMailRequest = { response: Promise<Response | null> };
export type StartMailSubmit = (start: () => StartedMailRequest) => Promise<StartedMailRequest | undefined>;

export function mailRequest(key: string, body?: string, startSubmit?: StartMailSubmit): Promise<MailReply> {
  return requestReceipt(body === undefined ? "GET" : "POST", key, body, startSubmit);
}

export function cancelMailRequest(key: string): Promise<MailReply> {
  return requestReceipt("DELETE", key);
}

/** Asks for a receipt that cannot exist. Anything but a clear "no" means the email service is not answering. */
export const mailAnswers = async () => (await mailRequest("fold-mail-check")).status !== "unavailable";

async function requestReceipt(method: "GET" | "POST" | "DELETE", key: string, body?: string,
  startSubmit?: StartMailSubmit): Promise<MailReply> {
  const endpoint = emailEndpoint(), region = process.env.AWS_REGION;
  if (!endpoint || !region) return { status: "unavailable" };
  endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/v1/send" + (method === "POST" ? "" : "/" + encodeURIComponent(key));
  try {
    const signer = new SignatureV4({ credentials, region, service: "execute-api", sha256: Hash.bind(null, "sha256") });
    const request = await signer.sign(new HttpRequest({
      method, protocol: endpoint.protocol, hostname: endpoint.hostname,
      port: endpoint.port ? Number(endpoint.port) : undefined,
      path: endpoint.pathname, body, headers: {
        host: endpoint.host,
        ...(method === "POST" ? { "content-type": "application/json", "idempotency-key": key } : {}),
      },
    }));
    // Wrap the promise so the caller can release its lock after starting fetch
    // without waiting for the response. Handle transport failure immediately.
    const start = () => ({ response: fetch(endpoint, { method, body, headers: request.headers,
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000) }).catch(() => null) });
    const started = method === "POST" && startSubmit ? await startSubmit(start) : start();
    const response = await started?.response;
    if (!response) return { status: "unavailable" };
    if (method !== "POST" && response.status === 404) return { status: "missing" };
    if (method === "POST" && response.status === 409) return { status: "conflict" };
    if (method === "DELETE") {
      if (response.status !== 200 && response.status !== 409) return { status: "unavailable" };
      const receipt = parseMailReceipt(await response.json());
      if (receipt && (response.status === 200) === (receipt.status === "cancelled")) return receipt;
      return { status: "unavailable" };
    }
    if (response.status !== 200 && !(method === "POST" && response.status === 202)) return { status: "unavailable" };
    const receipt = parseMailReceipt(await response.json());
    if (receipt && (response.status !== 202 || receipt.status === "queued")) return receipt;
  } catch { /* Transport and malformed responses cannot establish a provider rejection. */ }
  return { status: "unavailable" };
}
