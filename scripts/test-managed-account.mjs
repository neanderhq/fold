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
const unknownEmail = `unknown-${randomUUID()}@example.invalid`;
const disabledEmail = `disabled-${randomUUID()}@example.invalid`;
const password = "First fictional Fold password!";
const changed = "Replacement fictional Fold password!";
const scenario = process.argv[2] ?? "legacy";
const addressPrefix = `2001:db8:${randomInt(65536).toString(16)}:${randomInt(65536).toString(16)}::`;
let ip = 0;
const client = (path, { body, cookie, from = origin, address } = {}) => fetch(origin + path, {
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
    const item = messages.find(({ message }) => message.to.includes(email) && message.subject === "Reset your Fold password");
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
async function waitForLinkCount(expected) {
  for (let i = 0; i < 50; i++) {
    if ((await linkRequests()).filter(request => request.email === email).length === expected) return;
    await delay(100);
  }
  assert.fail("The built app did not issue the expected account-link request.");
}
async function requestReset(recipient) {
  return (await expect("/api/auth/request-password-reset", { body: { email: recipient } })).json();
}
async function completedReset(recipient, outcome) {
  const path = process.env.FOLD_RECOVERY_TEST_EVENTS;
  assert.ok(path, "Require the packaged recovery completion observer");
  const previous = await readFile(path, "utf8");
  const response = await requestReset(recipient);
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const events = await readFile(path, "utf8");
    if (events !== previous) {
      assert.equal(events, previous + outcome + "\n");
      return response;
    }
    await delay(50);
  }
  assert.fail("The built app did not finish the recovery attempt");
}
async function verify() {
  const before = await credentialCalls();
  if (scenario === "wrong-origin" || scenario === "invalid-mode") {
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
  if (scenario === "missing-key") {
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
  const unknown = scenario === "app-pass"
    ? await completedReset(unknownEmail, "completed")
    : await requestReset(unknownEmail);
  if (scenario === "app-pass") {
    await expect("/api/auth/sign-up/email", { body: { name: "Disabled fixture owner", email: disabledEmail, password } });
    const disabled = await identity.getUserByEmail(disabledEmail);
    const [profile] = (await db.query('SELECT native_uid FROM "user" WHERE email=$1', [disabledEmail])).rows;
    assert.equal(profile?.native_uid, disabled.uid);
    assert.equal((await identity.updateUser(disabled.uid, { disabled: true })).disabled, true);
    assert.deepEqual(await completedReset(disabledEmail, "completed"), unknown);
    assert.deepEqual(await credentialCalls(), before);
    assert.equal(await countMailJobs(disabledEmail), 0);
    console.log("FOLD_DISABLED_IDENTITY_RECOVERY_PASSED: generic response, zero credential calls, zero mail jobs");
  }
  await linkMode(scenario === "app-pass" ? "redirect" : "unavailable");
  const unissued = await (await expect("/api/auth/request-password-reset", { body: { email } })).json();
  assert.deepEqual(unissued, unknown);
  await waitForLinkCount(1);
  assert.equal(await countMailJobs(), 0);
  await linkMode("issue");
  const known = await (await expect("/api/auth/request-password-reset", { body: { email } })).json();
  assert.deepEqual(known, unknown, "Recovery always confirms generically.");
  const message = await delivery();
  assert.deepEqual((await linkRequests()).filter(request => request.email === email), [
    { purpose: "reset", email }, { purpose: "reset", email },
  ]);
  const after = await credentialCalls();
  assert.equal(after.redirect, before.redirect, "An account-link redirect must never be followed");
  if (scenario === "app-pass") {
    assert.equal(after.appPass - before.appPass, 2);
    assert.equal(after.metadata, before.metadata, "Shared mode must not mint a Google token");
    assert.equal(after.google, before.google, "Shared mode must not make a legacy request");
  } else {
    assert.equal(after.google - before.google, 2);
    assert.ok(after.metadata > before.metadata, "Google mode must mint an audience-bound token");
    assert.equal(after.appPass, before.appPass);
  }
  assert.equal((await linkRequests()).some(request => request.email === unknownEmail), false);
  const link = new URL(message.text.match(/https?:\/\/[^\s]+/)[0]);
  assert.equal(link.origin, origin);
  assert.ok(message.html.includes(link.href));
  assert.match(message.html, /works once/);
  const [job] = (await db.query("SELECT state,payload FROM mail_jobs WHERE recipient=$1 AND scope=$2",
    [email, "recovery:" + user.id])).rows;
  assert.equal(job.state, "queued");
  assert.equal(job.payload, null);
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
  await expect("/api/auth/request-password-reset", { body: { email } });
  await expect("/api/auth/request-password-reset", { body: { email } }, 429);
  const reset = scenario === "app-pass" ? "origin-bound reset" : "audience-bound reset";
  console.log(`FOLD_MANAGED_ACCOUNT_PASSED: native signup, tenant separation, hash-only sessions, ${reset}, generic failure, SES message, single use, revocation and persisted form`);
}
try {
  await verify();
  console.log(`FOLD_ACCOUNT_LINK_CREDENTIAL_PASSED: ${scenario}`);
} finally {
  await db.query('DELETE FROM "user" WHERE email IN ($1, $2)', [email, disabledEmail]);
  await db.end();
  await deleteApp(fixture);
}
