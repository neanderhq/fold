import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import type { FoldTransaction } from "./db";
import { mailConfigured, mailRequest, type MailMessage, type MailReceipt } from "./managed-email";
import { mailJobs } from "./schema";

export type MailJobState = "pending" | "unconfirmed" | "conflict" | MailReceipt["status"];

function encryptionKey() {
  return createHmac("sha256", process.env.FOLD_APP_SECRET!).update("Fold managed email payload v1").digest();
}

// Reset links and verification codes are bearer secrets. Seal the exact wire
// body for any ambiguous replay and remove it once no further POST is needed.
function seal(key: string, wireBody: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(key));
  const body = Buffer.concat([cipher.update(wireBody, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url");
}

function open(key: string, payload: string) {
  const body = Buffer.from(payload, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", encryptionKey(), body.subarray(0, 12));
  cipher.setAAD(Buffer.from(key));
  cipher.setAuthTag(body.subarray(12, 28));
  return Buffer.concat([cipher.update(body.subarray(28)), cipher.final()]).toString("utf8");
}

export async function queueMail(tx: FoldTransaction, key: string, message: MailMessage, expiresAt: Date,
  link: { scope?: string; responseId?: string } = {}) {
  if (!link.responseId) {
    await tx.update(mailJobs).set({ payload: null }).where(and(isNull(mailJobs.responseId),
      isNotNull(mailJobs.payload), lt(mailJobs.expiresAt, new Date())));
  }
  await tx.insert(mailJobs).values({ key, recipient: message.to, ...link, expiresAt,
    payload: seal(key, JSON.stringify(message)) });
}

export async function recentRecoveryMail(tx: FoldTransaction, scope: string) {
  const [job] = await tx.select().from(mailJobs).where(and(eq(mailJobs.scope, scope), gt(mailJobs.expiresAt, new Date())))
    .orderBy(desc(mailJobs.createdAt)).limit(1);
  if (job && (["pending", "unconfirmed", "uncertain"].includes(job.state) || Date.now() - job.createdAt.getTime() < 60_000)) {
    return job.key;
  }
  return null;
}

export async function storedMail(tx: FoldTransaction, key: string) {
  const [job] = await tx.select().from(mailJobs).where(eq(mailJobs.key, key)).for("update");
  return job;
}

export async function retryRejectedMail(tx: FoldTransaction, key: string,
  job: Awaited<ReturnType<typeof storedMail>>, expiresAt: Date) {
  if (job?.state !== "rejected" || !job.payload || !job.responseId) return false;
  await tx.insert(mailJobs).values({ key, recipient: job.recipient, responseId: job.responseId,
    expiresAt, payload: seal(key, open(job.key, job.payload)) });
  await tx.update(mailJobs).set({ payload: null }).where(eq(mailJobs.key, job.key));
  return true;
}

export async function advanceMail(tx: FoldTransaction, key: string, allowSubmit = true, firstAttempt = false) {
  const job = await storedMail(tx, key);
  if (!job || !mailConfigured()) return job;
  if (job.state === "accepted" || job.state === "rejected" || job.state === "expired" || job.state === "conflict") return job;
  const first = job.state === "pending" || (firstAttempt && job.state === "unconfirmed");
  const canPost = allowSubmit && Boolean(job.payload) && job.expiresAt.getTime() > Date.now();
  let reply = first && canPost
    ? await mailRequest(key, open(key, job.payload!))
    : await mailRequest(key);
  if (!first && reply.status === "missing" && canPost && job.state === "unconfirmed") {
    reply = await mailRequest(key, open(key, job.payload!));
  }
  if ((reply.status === "missing" && job.expiresAt.getTime() <= Date.now()) &&
      (job.state === "pending" || job.state === "unconfirmed")) reply = { status: "expired" };
  let update: Partial<typeof mailJobs.$inferInsert>;
  switch (reply.status) {
    case "missing":
      return job;
    case "unavailable":
      if (job.state === "queued" || job.state === "uncertain" || !canPost) return job;
      update = { state: "unconfirmed" };
      break;
    case "conflict":
      update = { state: "conflict", payload: null };
      break;
    default:
      update = { state: reply.status, receipt: reply,
        payload: job.responseId && ["queued", "uncertain", "rejected"].includes(reply.status) ? job.payload : null };
  }
  await tx.update(mailJobs).set(update).where(eq(mailJobs.key, key));
  return { ...job, ...update };
}
