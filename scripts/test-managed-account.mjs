import assert from "node:assert/strict";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import pg from "pg";

const { FOLD_APP_URL: origin, NEANDER_EMAIL_API_URL: mail, DATABASE_URL: connectionString,
  FIREBASE_AUTH_EMULATOR_HOST: emulator, NEANDER_AUTH_PROJECT_ID: projectId, NEANDER_AUTH_TENANT_ID: tenantId } = process.env;
for (const url of [origin, mail, connectionString, `http://${emulator}`]) {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url).hostname), "Use only isolated fixtures.");
}
assert.equal(connectionString, process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);
const db = new pg.Client({ connectionString });
await db.connect();
const fixture = initializeApp({ projectId }, "fold-account-test");
const manager = getAuth(fixture).tenantManager();
const identity = manager.authForTenant(tenantId);
const email = `manage-${randomUUID()}@example.invalid`;
const unrelatedEmail = `owner-${randomUUID()}@example.invalid`;
const unknownEmail = `unknown-${randomUUID()}@example.invalid`;
const disabledEmail = `disabled-${randomUUID()}@example.invalid`;
const password = "First fictional Fold password!";
const changed = "Replacement fictional Fold password!";
const scenario = process.argv[2];
const isPreview = scenario === "preview";
const addressPrefix = `2001:db8:${randomInt(65536).toString(16)}:${randomInt(65536).toString(16)}::`;
let ip = 0;
const client = (path, { body, cookie, from = origin, address, signal } = {}) => fetch(origin + path, {
  signal,
  method: body === undefined ? "GET" : "POST", headers: {
    ...(body === undefined ? {} : { "content-type": "application/json", origin: from }),
    ...(cookie ? { cookie } : {}), "x-forwarded-for": address ?? addressPrefix + (++ip).toString(16),
  }, body: body === undefined ? undefined : JSON.stringify(body),
});
async function expect(path, options, status = 200) {
  const response = await client(path, options);
  assert.equal(response.status, status, await response.clone().text());
  return response;
}
async function signIn(nextPassword = password) {
  const result = await expect("/api/auth/sign-in/email", { body: { email, password: nextPassword } });
  return result.headers.getSetCookie()[0].split(";")[0];
}
async function delivery() {
  for (let i = 0; i < 50; i++) {
    const messages = await (await fetch(mail + "/fixture/events")).json();
    const item = messages.find(({ message }) => message.to.includes(email) && message.subject === "Reset your Neander Form Builder password");
    if (item) return item.message;
    await delay(100);
  }
  throw new Error("No managed recovery message reached the fictional inbox.");
}
const linkRequests = () => fetch(mail + "/fixture/account-links").then(response => response.json());
const credentialCalls = () => fetch(mail + "/fixture/account-link-credentials").then(response => response.json());
async function linkMode(mode) {
  const result = await fetch(mail + "/fixture/account-link-mode", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode }),
  });
  assert.equal(result.status, 204);
}
async function requestReset(recipient, signal) {
  return (await expect("/api/auth/request-password-reset", { body: { email: recipient }, signal })).json();
}
async function completedReset(recipient, outcome) {
  const path = process.env.FOLD_RECOVERY_TEST_EVENTS;
  assert.ok(path, "Require the packaged recovery completion observer");
  const previous = await readFile(path, "utf8");
  const response = await requestReset(recipient);
  assert.equal(await readFile(path, "utf8"), previous + outcome + "\n",
    "The built app finishes its recovery attempt before returning the response");
  return response;
}

async function verifyRecoveryConcurrency(unknown, cookie) {
  const form = await (await expect("/api/forms", { body: {}, cookie }, 201)).json();
  const gate = (stage, options) => fetch(`${mail}/fixture/recovery-gates/${stage}`, options);
  const stages = ["issuer", "mail"];
  const observed = process.env.FOLD_RECOVERY_TEST_EVENTS;
  const previous = await readFile(observed, "utf8");
  let primary;
  try {
    for (const stage of stages) {
      assert.equal((await gate(stage, { method: "PUT", body: JSON.stringify({ recipient: email }) })).status, 204);
    }
    primary = requestReset(email, AbortSignal.timeout(25000));
    // Attach a handler immediately so fixture cleanup can run even if the request fails early.
    void primary.catch(() => {});
    for (const stage of stages) {
      const waiting = AbortSignal.timeout(8000);
      while (!(await (await gate(stage, { signal: waiting })).json()).entered) {
        await delay(25, undefined, { signal: waiting });
      }
      const [{ open }] = (await db.query(`SELECT count(*)::int AS open FROM pg_stat_activity
        WHERE datname = current_database() AND state LIKE 'idle in transaction%'`)).rows;
      assert.equal(open, 0, `No Fold transaction remains open while the ${stage} fixture is paused`);
      const signal = AbortSignal.timeout(3000);
      const [response, duplicate] = await Promise.all([
        expect(`/api/forms/${form.id}`, { cookie, signal }), requestReset(email, signal),
      ]);
      assert.equal((await response.json()).id, form.id, `Unrelated owner can read during ${stage} I/O`);
      assert.deepEqual(duplicate, unknown, `Overlapping request finishes during ${stage} I/O`);
      assert.equal((await gate(stage, { method: "DELETE" })).status, 204);
    }
    assert.deepEqual(await primary, unknown, "Recovery always confirms generically.");
    assert.equal(await readFile(observed, "utf8"), previous + "completed\n".repeat(3),
      "All three recovery requests finished their recovery work before returning");
    const messages = await (await fetch(mail + "/fixture/events")).json();
    assert.equal(messages.filter(({ message }) => message.to.includes(email) && message.subject === "Reset your Neander Form Builder password").length, 1,
      "Overlapping recovery requests produce one logical send");
  } finally {
    await Promise.all(stages.map(stage => gate(stage, { method: "DELETE" })));
    await primary?.catch(() => {});
  }
}

async function verify() {
  const before = await credentialCalls();
  if (["wrong-origin", "missing-mode", "invalid-mode", "retired-mode"].includes(scenario)) {
    await expect("/api/auth/request-password-reset", { body: { email } }, 503);
    assert.deepEqual(await credentialCalls(), before);
    return;
  }
  const foreign = await manager.createTenant({ displayName: "Separate fixture tenant", emailSignInConfig: { enabled: true, passwordRequired: true } });
  await manager.authForTenant(foreign.tenantId).createUser({ email, password });
  await expect("/api/auth/sign-in/email", { body: { email, password } }, 401);
  const registration = await expect("/api/auth/sign-up/email", { body: { name: "Avery Lane", email, password } });
  const { user } = await registration.json();
  const countMailJobs = async (recipient = email) => (await db.query(
    "SELECT count(*)::int AS count FROM mail_jobs WHERE recipient=$1", [recipient],
  )).rows[0].count;
  if (scenario === "missing-key" || scenario === "missing-preview-helper") {
    const unknown = await completedReset(unknownEmail, "completed");
    assert.deepEqual(await completedReset(email, "failed"), unknown);
    assert.deepEqual(await credentialCalls(), before);
    assert.equal(await countMailJobs(), 0);
    return;
  }
  await expect("/api/auth/sign-up/email", { body: { name: "Another name", email, password } }, 400);
  const original = registration.headers.getSetCookie()[0].split(";")[0], second = await signIn();
  assert.match(registration.headers.getSetCookie()[0], /HttpOnly/i);
  const token = original.split("=")[1];
  const [stored] = (await db.query("SELECT token FROM session WHERE user_id = $1 AND id = $2", [
    user.id, createHash("sha256").update(token).digest("hex"),
  ])).rows;
  assert.ok(stored && stored.token !== token, "Only a cookie hash enters PostgreSQL.");
  const form = await (await expect("/api/forms", { body: {}, cookie: original }, 201)).json();

  await expect("/api/auth/request-password-reset", { from: "https://wrong.example", body: { email } }, 403);
  const unknown = await completedReset(unknownEmail, "completed");
  await expect("/api/auth/sign-up/email", { body: { name: "Disabled fixture owner", email: disabledEmail, password } });
  const disabled = await identity.getUserByEmail(disabledEmail);
  const [profile] = (await db.query('SELECT native_uid FROM "user" WHERE email=$1', [disabledEmail])).rows;
  assert.equal(profile?.native_uid, disabled.uid);
  assert.equal((await identity.updateUser(disabled.uid, { disabled: true })).disabled, true);
  assert.deepEqual(await completedReset(disabledEmail, "completed"), unknown);
  assert.deepEqual(await credentialCalls(), before);
  assert.equal(await countMailJobs(disabledEmail), 0);
  console.log("FOLD_DISABLED_IDENTITY_RECOVERY_PASSED: generic response, zero credential calls, zero mail jobs");
  const unrelated = await expect("/api/auth/sign-up/email", {
    body: { name: "Unrelated fixture owner", email: unrelatedEmail, password },
  });
  const unrelatedCookie = unrelated.headers.getSetCookie()[0].split(";")[0];
  await linkMode(isPreview ? "no_action" : "redirect");
  const unissued = await completedReset(unrelatedEmail, isPreview ? "completed" : "failed");
  assert.deepEqual(unissued, unknown);
  assert.equal((await linkRequests()).filter(request => request.email === unrelatedEmail).length, 1);
  assert.equal(await countMailJobs(unrelatedEmail), 0);
  await linkMode("issue");
  await db.query("INSERT INTO recovery_claims (user_id, token, expires_at) VALUES ($1, $2, now() - interval '1 second')",
    [user.id, randomUUID()]);
  await verifyRecoveryConcurrency(unknown, unrelatedCookie);
  const message = await delivery();
  assert.deepEqual((await linkRequests()).filter(request => request.email === email), [
    { purpose: "reset", email },
  ]);
  console.log("FOLD_RECOVERY_CONCURRENCY_PASSED: unrelated form reads during both provider calls, one issuance, one logical send");
  const credential = isPreview ? "preview" : "appPass";
  assert.deepEqual(await credentialCalls(), { ...before, [credential]: before[credential] + 2 },
    "Only the selected credential path may issue links, and redirects must not be followed");
  assert.equal((await linkRequests()).some(request => request.email === unknownEmail), false);
  const link = new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
  assert.equal(link.origin, origin);
  assert.ok(message.html.includes(link.href));
  assert.match(message.html, /works once/);
  const [job] = (await db.query("SELECT state,payload FROM mail_jobs WHERE recipient=$1 AND scope=$2",
    [email, "recovery:" + user.id])).rows;
  assert.equal(job.state, "queued");
  assert.equal(job.payload, null);
  assert.equal((await db.query("SELECT token FROM recovery_claims WHERE user_id=$1", [user.id])).rowCount, 0);
  assert.equal(link.pathname, "/reset-password");
  assert.equal(link.search, "");
  const code = new URLSearchParams(link.hash.slice(1)).get("token");
  await expect("/api/auth/reset-password", { body: { token: "invalid-code", newPassword: changed } }, 400);
  await expect("/api/auth/reset-password", { body: { token: code, newPassword: "short" } }, 400);
  await expect("/api/auth/reset-password", { body: { token: code, newPassword: changed } });
  await expect("/api/auth/reset-password", { body: { token: code, newPassword: changed } }, 400);
  await expect("/api/me", { cookie: original }, 401);
  await expect("/api/me", { cookie: second }, 401);
  await expect("/api/auth/sign-in/email", { body: { email, password } }, 401);
  const current = await signIn(changed);
  await expect("/api/forms/" + form.id, { cookie: current });
  await expect("/api/auth/sign-out", { cookie: current, body: {} });
  await expect("/api/me", { cookie: current }, 401);
  const restored = await signIn(changed);
  const native = await identity.getUserByEmail(email);
  await identity.updateUser(native.uid, { disabled: true });
  await expect("/api/me", { cookie: restored }, 401);
  await identity.updateUser(native.uid, { disabled: false });
  const revocable = await signIn(changed);
  await delay(1100);
  await identity.revokeRefreshTokens(native.uid);
  await expect("/api/me", { cookie: revocable }, 401);
  await expect("/api/auth/request-password-reset", { body: { email } }, 429);
  const reset = isPreview ? "mounted Preview reset" : "origin-bound reset";
  console.log(`FOLD_MANAGED_ACCOUNT_PASSED: native signup, tenant separation, hash-only sessions, ${reset}, generic failure, SES message, single use, revocation and persisted form`);
}
try {
  await verify();
  console.log(`FOLD_ACCOUNT_LINK_CREDENTIAL_PASSED: ${scenario}`);
} finally {
  await db.query('DELETE FROM "user" WHERE email IN ($1, $2, $3)', [email, disabledEmail, unrelatedEmail]);
  await db.end();
  await deleteApp(fixture);
}
