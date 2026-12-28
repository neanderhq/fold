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

test("managed mail starts POST under the submission guard and waits for the reply after release", { timeout: 3000 }, async t => {
  const bindings = {
    FOLD_APP_URL: "http://127.0.0.1:3000",
    FOLD_APP_SECRET: "fixture-only",
    NEANDER_EMAIL_API_URL: "http://127.0.0.1:3001",
    AWS_REGION: "us-east-1",
    AWS_ACCESS_KEY_ID: "fixture-only",
    AWS_SECRET_ACCESS_KEY: "fixture-only",
  };
  for (const [key, value] of Object.entries(bindings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const { mailRequest } = await import("../server/managed-email.ts");
  const reply = Promise.withResolvers();
  const released = Promise.withResolvers();
  let guarded = false;
  let authorized = false;
  let startedUnderGuard = false;
  const fetchFixture = t.mock.method(globalThis, "fetch", (_url, options) => {
    startedUnderGuard = guarded && options.method === "POST";
    return reply.promise;
  });
  const guard = async start => {
    if (!authorized) return;
    guarded = true;
    try { return start(); }
    finally {
      guarded = false;
      released.resolve();
    }
  };
  assert.deepEqual(await mailRequest("fold-fixture", "{}", guard), { status: "unavailable" });
  assert.equal(fetchFixture.mock.callCount(), 0);
  authorized = true;
  const pending = mailRequest("fold-fixture", "{}", guard);
  await released.promise;
  assert.equal(startedUnderGuard, true);
  assert.equal(guarded, false);
  reply.resolve(Response.json({ status: "queued" }, { status: 202 }));
  assert.deepEqual(await pending, { status: "queued" });
});
