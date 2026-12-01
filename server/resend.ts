export type ResendMessage = { from: string; to: string; subject: string; text: string; html?: string };

export function sendResendMessage(apiKey: string, idempotencyKey: string, { from, to, subject, text, html }: ResendMessage, send: typeof fetch = fetch) {
  return send("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({ from, subject, text, html, to: [to] }),
    signal: AbortSignal.timeout(10_000),
    redirect: "error",
  });
}
