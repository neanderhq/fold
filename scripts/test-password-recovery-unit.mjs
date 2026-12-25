import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

const root = new URL("../", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) return nextResolve(new URL(specifier.slice(2) + ".ts", root).href, context);
  if (specifier.startsWith(".") && context.parentURL?.startsWith(root) && !context.parentURL.includes("/node_modules/") && !/\.[a-z]+$/i.test(specifier)) {
    return nextResolve(new URL(specifier + ".ts", context.parentURL).href, context);
  }
  return nextResolve(specifier, context);
} });

const { resetEmail } = await import("../server/password-recovery.ts");

test("recovery email uses the provided first-party link safely", () => {
  const url = 'https://fold.example.invalid/reset-password#token=fictional&test="escape"';
  const email = resetEmail(url);
  assert.match(email.subject, /Reset your Neander Form Builder password/);
  assert.ok(email.text.includes(url));
  assert.ok(email.html.includes("fictional&amp;test=&quot;escape&quot;"));
  assert.match(email.text, /works once/);
});
test("Neander mail declines without managed runtime bindings", async () => {
  const { mailConfigured, mailRequest, parseMailReceipt } = await import("../server/managed-email.ts");
  assert.equal(mailConfigured(), false);
  assert.deepEqual(await mailRequest("fold-fixture", "{}"), { status: "unavailable" });
  assert.deepEqual(parseMailReceipt({ status: "queued" }), { status: "queued" });
  assert.equal(parseMailReceipt({ status: "accepted" }), null);
  assert.deepEqual(parseMailReceipt({ status: "accepted", provider_message_id: "mail-1" }),
    { status: "accepted", provider_message_id: "mail-1" });
  assert.deepEqual(parseMailReceipt({ status: "uncertain", retry_at: 123 }), { status: "uncertain", retry_at: 123 });
  assert.equal(parseMailReceipt({ status: "uncertain", retry_at: "invalid" }), null);
});
