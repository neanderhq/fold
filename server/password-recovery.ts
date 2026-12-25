import { randomUUID } from "node:crypto";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { getDb } from "./db";
import { resolveAuthBaseURL } from "./auth-base-url";
import { HttpError } from "./http";
import { identityRequest, tenantAuth } from "./managed-identity";
import { mailConfigured, type MailMessage } from "./managed-email";
import { observeMail, queueMail, recentRecoveryMail, storedMail } from "./mail-jobs";
import { mailJobs, recoveryClaims, session, user } from "./schema";
import { canRequestResetCode, requestResetCode, resetCodePattern } from "./account-links";

export const RESET_CONFIRMATION = "If an account exists for that email, a reset link will be sent.";
export const recoveryConfiguration = (action: "request" | "redeem" = "request") => ({
  enabled: mailConfigured() && (action === "redeem" || canRequestResetCode()),
});

export function resetEmail(url: string) {
  const link = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");
  const expiry = `This link expires and works once.`;
  const ignore = "If you didn’t request this, you can ignore this email. Your password hasn’t changed.";

  return {
    subject: "Reset your Neander Form Builder password",
    text: `Reset your Neander Form Builder password\n\nOpen this link to choose a new password:\n${url}\n\n${expiry}\n\n${ignore}`,
    html: `<!doctype html>
<html lang="en">
<head><meta name="viewport" content="width=device-width, initial-scale=1"><meta charset="utf-8"><title>Reset your Neander Form Builder password</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#18181b;font-family:Inter,Arial,sans-serif;-webkit-text-size-adjust:100%">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#ffffff">
  <tr><td align="center" style="padding:32px 20px 48px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px">
      <tr><td style="padding:0 0 28px;border-bottom:1px solid #d5e0ed">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>
          <td aria-hidden="true" style="padding-right:12px">
            <table role="presentation" width="26" cellspacing="0" cellpadding="0" style="border:3px solid #192b40;border-radius:4px"><tr><td height="7"></td><td width="7" style="border-left:2px solid #192b40;border-bottom:2px solid #192b40"></td></tr><tr><td colspan="2" style="padding:5px 4px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td height="5" style="border-top:2px solid #192b40;border-bottom:2px solid #192b40"></td></tr></table></td></tr></table>
          </td>
          <td style="color:#192b40;font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-1px">Neander Form Builder</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:40px 0 28px">
        <h1 style="margin:0 0 20px;font-size:32px;line-height:1.2;letter-spacing:-1px;font-weight:700">Reset your password</h1>
        <p style="margin:0;color:#52525b;font-size:16px;line-height:1.6">Use the button below to choose a new password for your Neander Form Builder account.</p>
      </td></tr>
      <tr><td bgcolor="#eaf3ff" style="padding:24px;background:#eaf3ff;border-radius:12px">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#192b40" style="background:#192b40;border-radius:8px;text-align:center">
          <a href="${link}" style="display:inline-block;border:1px solid #192b40;border-radius:8px;padding:14px 24px;color:#ffffff;font-size:16px;line-height:1.5;font-weight:700;text-decoration:none">Reset password</a>
        </td></tr></table>
        <p style="margin:16px 0 0;color:#52525b;font-size:14px;line-height:1.6">${expiry}</p>
      </td></tr>
      <tr><td style="padding:28px 0 0">
        <p style="margin:0 0 32px;font-size:14px;line-height:1.6"><a href="${link}" style="display:inline-block;padding:12px 0;line-height:20px;color:#2563eb;text-decoration:underline">If the button doesn’t work, open the reset page.</a></p>
        <p style="margin:0;color:#52525b;font-size:14px;line-height:1.6">${ignore}</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`,
  };
}


export async function requestRecovery(email: string) {
  const db = getDb();
  const [profile] = await db.select({ id: user.id, nativeUid: user.nativeUid }).from(user).where(eq(user.email, email));
  if (!profile?.nativeUid) return;
  const native = tenantAuth();
  const account = await native.getUser(profile.nativeUid);
  if (account.disabled || account.email?.toLowerCase() !== email) return;
  const scope = "recovery:" + profile.id;
  const token = randomUUID();
  const owner = eq(recoveryClaims.userId, profile.id);
  const ownClaim = and(owner, eq(recoveryClaims.token, token));
  const now = sql`clock_timestamp()`;
  // Outlast normal provider deadlines and allow a later request to recover after a crash.
  const expiresAt = sql`${now} + interval '1 minute'`;
  const currentClaim = and(ownClaim, gt(recoveryClaims.expiresAt, now));
  const reservation = await db.transaction(async tx => {
    const [claim] = await tx.insert(recoveryClaims).values({ userId: profile.id, token, expiresAt })
      .onConflictDoUpdate({ target: recoveryClaims.userId, set: { token, expiresAt },
        setWhere: lte(recoveryClaims.expiresAt, now) }).returning({ token: recoveryClaims.token });
    if (claim) return { key: await recentRecoveryMail(tx, scope) };
  });
  if (!reservation) return;

  try {
    let key = reservation.key;
    let message: MailMessage | undefined;
    if (!key) {
      const code = await requestResetCode(email);
      if (!code) return;
      const link = new URL("/reset-password", resolveAuthBaseURL()!);
      link.hash = new URLSearchParams({ token: code }).toString();
      message = { to: email, ...resetEmail(link.href) };
      key = "fold-password-reset-" + randomUUID();
    }
    const mailKey = key;
    const job = await db.transaction(async tx => {
      const [claim] = await tx.update(recoveryClaims).set({ expiresAt }).where(currentClaim)
        .returning({ token: recoveryClaims.token });
      if (!claim) return;
      if (message) await queueMail(tx, mailKey, message, new Date(Date.now() + 15 * 60_000), { scope });
      const job = await storedMail(tx, mailKey);
      if (job?.state === "pending" && job.payload && job.expiresAt.getTime() > Date.now()) {
        // If the response is lost, reconcile this key before attempting another POST.
        await tx.update(mailJobs).set({ state: "unconfirmed" }).where(eq(mailJobs.key, mailKey));
      }
      return job;
    });
    if (!job) return;
    const update = await observeMail(job, true, false);
    if (update) await db.transaction(async tx => {
      const [claim] = await tx.delete(recoveryClaims).where(currentClaim).returning({ token: recoveryClaims.token });
      if (claim) await tx.update(mailJobs).set(update).where(eq(mailJobs.key, mailKey));
    });
  } finally {
    await db.delete(recoveryClaims).where(ownClaim);
  }
}

export async function confirmRecovery(token: unknown, password: unknown) {
  if (typeof token !== "string" || !resetCodePattern.test(token)) throw new HttpError(400, "Invalid reset link.");
  if (typeof password !== "string" || password.length < 10 || password.length > 128) throw new HttpError(400, "Enter a valid password.");
  const result = await identityRequest("resetPassword", { oobCode: token, newPassword: password });
  if (typeof result.email !== "string") throw new HttpError(503, "Could not confirm the password reset.");
  const db = getDb();
  const [profile] = await db.select({ id: user.id }).from(user).where(eq(user.email, result.email.toLowerCase()));
  if (profile) await db.delete(session).where(eq(session.userId, profile.id));
}
