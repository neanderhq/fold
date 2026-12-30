const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { Client } = require("pg");
const { chromium } = require("playwright");
const { verifyAlertAction } = require("./verify-alert-action.cjs");

const origin = process.env.FOLD_APP_URL;
const mail = process.env.NEANDER_EMAIL_API_URL;
const restartFile = process.env.FOLD_MAIL_RESTART_FILE;
const database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
assert.equal(process.env.DATABASE_URL, database);
for (const value of [origin, database, mail]) assert.ok(["127.0.0.1", "localhost"].includes(new URL(value).hostname));
async function json(response, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}
async function setMode(mode) {
  const response = await fetch(mail + "/fixture/mode", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
  });
  assert.equal(response.status, 204);
}
const ledger = () => fetch(mail + "/fixture/requests").then(response => response.json());
const alertSubject = "New response to “Untitled form”";
const alertKey = id => "fold-response-alert-" + id;
async function waitForGate(gate) {
  const signal = AbortSignal.timeout(4000);
  while (!(await (await fetch(gate, { signal })).json()).entered) {
    await delay(25, undefined, { signal });
  }
}

async function waitForClaimRelease(db, responseId) {
  const signal = AbortSignal.timeout(6000);
  while ((await db.query(
    "SELECT alert_claim_token FROM response_deliveries WHERE response_id = $1 AND kind = 'alert'",
    [responseId],
  )).rows[0]?.alert_claim_token) {
    await delay(25, undefined, { signal });
  }
}

async function setCancellation(key, mode) {
  const response = await fetch(mail + "/fixture/cancellation", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, mode }),
  });
  assert.equal(response.status, 204);
}
async function settle(key, status) {
  const response = await fetch(mail + "/fixture/settle", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, status }),
  });
  assert.equal(response.status, 204);
}
async function events(email, subject) {
  return (await (await fetch(mail + "/fixture/events")).json())
    .filter(item => item.message.to.includes(email) && item.message.subject === subject);
}

async function resume() {
  const record = JSON.parse(readFileSync(restartFile, "utf8"));
  const browser = await chromium.launch();
  const db = new Client({ connectionString: database });
  await db.connect();
  try {
    const owner = await browser.newContext({ baseURL: origin, storageState: record.session });
    const retry = () => owner.request.post(record.settingsPath, {
      headers: { origin }, data: { action: "retry", responseId: record.responseId, kind: "alert" },
    });
    assert.equal((await json(await retry())).status, "uncertain");
    assert.equal((await ledger()).filter(row => row.key === record.key && row.method === "POST").length, 1,
      "A still-active claim suppresses replay after restart");
    await db.query(`
      UPDATE response_deliveries SET alert_claim_expires_at = now() - interval '1 second'
      WHERE response_id = $1 AND kind = 'alert'
    `, [record.responseId]);
    const claims = await Promise.all([retry(), retry(), retry()]);
    assert.ok(claims.every(response => [200, 409].includes(response.status())));
    const readStatus = async () => {
      const activity = await json(await owner.request.get(record.settingsPath));
      return activity.recent.find(row => row.responseId === record.responseId).status;
    };
    // Concurrent requests may all share the in-flight POST. Its first receipt
    // can be queued, so check provider acceptance separately when needed.
    if (await readStatus() === "queued") await json(await retry());
    assert.equal(await readStatus(), "accepted");
    const attempts = (await ledger()).filter(row => row.key === record.key && row.method === "POST");
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].body, attempts[1].body);
    assert.equal((await events(record.ownerEmail, alertSubject)).filter(item => item.key === record.key).length, 1);
    const recoveryKey = alertKey(record.cancelResponseId);
    const cancellation = await json(await owner.request.post(record.settingsPath, {
      headers: { origin }, data: { action: "retry", responseId: record.cancelResponseId, kind: "alert" },
    }));
    assert.equal(cancellation.status, "cancelled");
    assert.equal((await ledger()).filter(row => row.key === recoveryKey && row.method === "POST").length, 1);
    console.log("FOLD_EMAIL_RESTART_PASSED: original bytes and key after process restart and concurrent claims");
    console.log("FOLD_ALERT_CANCELLATION_RESTART_PASSED: denied cancellation retried after restart with no new send");
  } finally {
    await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[record.ownerEmail, record.otherEmail]]);
    await db.end();
    await browser.close();
  }
}

async function main() {
  const browser = await chromium.launch();
  const db = new Client({ connectionString: database });
  await db.connect();
  const run = randomUUID();
  const ownerEmail = `alerts-${run}@example.invalid`;
  const otherEmail = `elsewhere-${run}@example.invalid`;
  const owner = await browser.newContext({ baseURL: origin, viewport: { width: 375, height: 812 }, hasTouch: true });
  const other = await browser.newContext({ baseURL: origin });
  const visitor = await browser.newContext({ baseURL: origin });
  const headers = { origin };
  let handoff = false;
  try {
    for (const [context, email] of [[owner, ownerEmail], [other, otherEmail]]) {
      await json(await context.request.post("/api/auth/sign-up/email", { headers, data: {
        email, name: "Workshop organizer", password: "Fictional alerts password!",
      } }));
    }
    const form = await json(await owner.request.post("/api/forms", { headers, data: {} }), 201);
    const unrelatedForm = await json(await other.request.post("/api/forms", { headers, data: {} }), 201);
    const formPath = `/api/forms/${form.id}`, publicPath = `/api/public/forms/${form.id}`, settingsPath = formPath + "/integrations";
    const question = form.draft.question.id;
    const consent = { id: randomUUID(), type: "consent", label: "I agree to receive workshop updates.", required: true };
    const publish = async consentBlock => {
      await json(await owner.request.patch(formPath, { headers, data: {
        title: form.draft.title, blocks: [form.draft.question, consentBlock],
      } }));
      await json(await owner.request.post(formPath + "/publish", { headers, data: {} }));
    };
    await publish(consent);
    const original = await json(await visitor.request.get(publicPath));
    assert.deepEqual(original.blocks[1], consent);
    const settings = () => owner.request.get(settingsPath).then(jsonResponse => json(jsonResponse));
    const perform = (data, context = owner) => context.request.post(settingsPath, { headers, data });
    let revision = original.revision;
    const submit = (value = "Fictional private answer") => visitor.request.post(publicPath, {
      data: { answers: { [question]: value, [consent.id]: true }, revision },
    });
    async function submitAndFind(value = "Fictional private answer") {
      await json(await submit(value), 201);
      const results = await json(await owner.request.get(formPath + "/responses"));
      return results.find(result => result.answers[question] === value);
    }
    const alertState = async responseId => (await settings()).recent.find(item => item.responseId === responseId && item.kind === "alert");
    async function waitFor(responseId, status) {
      for (let i = 0; i < 50; i++) {
        const record = await alertState(responseId);
        if (record?.status === status) return record;
        await delay(100);
      }
      assert.equal((await alertState(responseId))?.status, status);
    }
    async function capture(page, name) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (!process.env.FOLD_CAPTURE_DIRECTORY) return;
      const dir = join(process.env.FOLD_CAPTURE_DIRECTORY, "screenshots");
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, "managed-delivery-" + name + ".png"), animations: "disabled", fullPage: true });
    }

    assert.equal((await other.request.get(settingsPath)).status(), 404);
    assert.equal((await visitor.request.get(settingsPath)).status(), 401);
    assert.equal((await perform({ action: "alert-start" }, other)).status(), 404);
    const page = await owner.newPage();
    await page.goto(`/forms/${form.id}/integrations`);
    const alerts = page.getByRole("switch", { name: "Email me new responses", exact: true });
    const switched = async on => { await page.locator(`#alerts[aria-checked="${on}"]:not([disabled])`).waitFor(); };
    const recent = page.getByRole("button", { name: "Recent emails", exact: true });
    const openRecent = async () => { await recent.waitFor(); if (await recent.getAttribute("aria-expanded") !== "true") await recent.press("Enter"); };
    await page.waitForURL(`**/forms/${form.id}/settings`);
    await switched(false);
    // The address the owner signs in with needs no code.
    await alerts.press("Space"); await switched(true);
    await page.reload(); await switched(true);
    assert.equal((await settings()).alert.address, ownerEmail);
    assert.equal((await events(ownerEmail, "Verify your Neander Form Builder alert address")).length, 0);

    const updatedConsent = { ...consent, label: "I agree to receive monthly workshop updates." };
    await publish(updatedConsent);
    assert.equal((await json(await submit(), 409)).code, "refresh_required");
    assert.deepEqual(await json(await owner.request.get(formPath + "/responses")), []);
    assert.deepEqual((await settings()).recent, []);
    const current = await json(await visitor.request.get(publicPath));
    assert.deepEqual(current.blocks[1], updatedConsent);
    assert.notEqual(current.revision, original.revision);
    revision = current.revision;
    assert.equal((await submit("")).status(), 400);
    assert.equal((await events(ownerEmail, alertSubject)).length, 0);
    const sendGate = mail + "/fixture/recovery-gates/mail";
    assert.equal((await fetch(sendGate, { method: "PUT", body: JSON.stringify({ recipient: ownerEmail }) })).status, 204);
    let accepted;
    try {
      accepted = await submitAndFind();
      await waitForGate(sendGate);
      // The POST starts inside the authorization transaction. Give its commit
      // time to finish while the fixture still holds the provider response.
      const deadline = Date.now() + 1000;
      for (;;) {
        const [{ open }] = (await db.query(`
          SELECT count(*)::int AS open FROM pg_stat_activity
          WHERE datname = current_database() AND state LIKE 'idle in transaction%'
        `)).rows;
        if (open === 0) break;
        assert.ok(Date.now() < deadline, "No database transaction is held while managed alert mail is paused");
        await delay(25);
      }
      const unrelated = await json(await other.request.get(`/api/forms/${unrelatedForm.id}`, { timeout: 2500 }));
      assert.equal(unrelated.id, unrelatedForm.id, "An unrelated workspace can read its form during alert delivery");
    } finally {
      assert.equal((await fetch(sendGate, { method: "DELETE" })).status, 204);
    }
    assert.equal(accepted.answers[consent.id], true);
    assert.deepEqual(accepted.schemaSnapshot.blocks[1], current.blocks[1]);
    await waitFor(accepted.id, "queued");
    const check = async id => json(await perform({ action: "retry", responseId: id, kind: "alert" }));
    await check(accepted.id);
    await waitFor(accepted.id, "accepted");
    const firstAlert = (await events(ownerEmail, alertSubject)).at(-1).message;
    assert.ok(firstAlert.text.includes(`/forms/${form.id}/responses?response=${accepted.id}`));
    assert.ok(!firstAlert.text.includes("Fictional private answer"));
    assert.ok(firstAlert.html.includes(`href="${origin}/forms/${form.id}/responses?response=${accepted.id}"`));
    assert.ok(!firstAlert.html.includes("Fictional private answer"));
    assert.equal((await visitor.request.get(formPath + "/responses/" + accepted.id)).status(), 401);
    assert.equal((await other.request.get(formPath + "/responses/" + accepted.id)).status(), 404);
    await json(await perform({ action: "retry", responseId: accepted.id, kind: "alert" }), 409);
    assert.equal((await events(ownerEmail, alertSubject)).length, 1);
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === alertKey(accepted.id)).length, 1);

    await setMode("rejected");
    const failed = await submitAndFind("Another private response");
    await waitFor(failed.id, "queued");
    await check(failed.id);
    const rejectedKey = (await waitFor(failed.id, "rejected")).retryKey;
    assert.ok(rejectedKey);
    assert.ok((await db.query("SELECT payload FROM mail_jobs WHERE key=$1", [rejectedKey])).rows[0].payload);
    await page.reload();
    await openRecent(); await page.getByText("Could not be sent", { exact: true }).waitFor();
    await capture(page, "rejection-phone");
    await verifyAlertAction(page, "Send again", "rejected");
    await setMode("ok");
    await page.getByRole("button", { name: "Send again" }).press("Enter");
    await page.getByRole("button", { name: "Send again" }).waitFor({ state: "hidden" });
    await waitFor(failed.id, "queued");
    const queuedAction = page.getByRole("button", { name: "Check again", exact: true });
    await queuedAction.evaluate(button => button.scrollIntoView({ block: "center" }));
    const queuedBox = await queuedAction.boundingBox();
    assert.ok(queuedBox);
    await page.touchscreen.tap(queuedBox.x + queuedBox.width / 2, queuedBox.y - 4);
    await waitFor(failed.id, "accepted");
    const failedPosts = (await ledger()).filter(row => row.method === "POST" && row.body.includes(failed.id));
    assert.equal(failedPosts.length, 2);
    assert.notEqual(failedPosts[0].key, failedPosts[1].key);
    assert.equal(failedPosts[0].body, failedPosts[1].body);

    await setMode("lost");
    const lost = await submitAndFind("Answer still received");
    await waitFor(lost.id, "uncertain");
    const key = "fold-response-alert-" + lost.id;
    for (let i = 0; i < 30 && !(await ledger()).some(row => row.key === key); i++) await delay(100);
    await waitForClaimRelease(db, lost.id);
    assert.equal((await check(lost.id)).status, "uncertain");
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === key).length, 1);
    await page.reload();
    await openRecent(); await page.getByText("Not sure if it was sent", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Send again" }).count(), 0);
    await capture(page, "unconfirmed-phone");
    await verifyAlertAction(page, "Check again", "unconfirmed");
    await settle(key, "accepted");
    await page.getByRole("button", { name: "Check again", exact: true }).press("Enter");
    await waitFor(lost.id, "accepted");
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === key).length, 1);

    await setMode("malformed");
    const malformed = await submitAndFind("Unknown request result");
    await waitFor(malformed.id, "uncertain");
    await check(malformed.id);
    await waitFor(malformed.id, "accepted");

    await setMode("conflict");
    const conflict = await submitAndFind("Conflicting provider request");
    await waitFor(conflict.id, "uncertain");
    for (let i = 0; i < 30 && (await alertState(conflict.id))?.canCheckMail !== false; i++) await delay(100);
    assert.match((await alertState(conflict.id)).detail, /will not be sent again/);
    assert.equal((await alertState(conflict.id)).canCheckMail, false);
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.body.includes(conflict.id)).length, 1);

    await setMode("expired");
    const expired = await submitAndFind("Expired provider work");
    await waitFor(expired.id, "queued");
    await check(expired.id);
    await waitFor(expired.id, "expired");
    await json(await perform({ action: "retry", responseId: expired.id, kind: "alert" }), 409);

    await setMode("rejected");
    const unretired = await submitAndFind("Definitively rejected before opt-out");
    await waitFor(unretired.id, "queued");
    await check(unretired.id);
    await waitFor(unretired.id, "rejected");
    await setMode("drop");
    const missing = await submitAndFind("Unknown POST with no receipt before opt-out");
    await waitFor(missing.id, "uncertain");
    await waitForClaimRelease(db, missing.id);
    await db.query(`
      UPDATE response_deliveries SET alert_claim_token = $1, alert_claim_expires_at = now() + interval '1 minute'
      WHERE response_id = $2 AND kind = 'alert'
    `, [randomUUID(), missing.id]);
    await setMode("queued");
    const compatibility = [];
    for (const mode of ["absent", "denied", "malformed"]) {
      const row = await submitAndFind("Cancellation route " + mode);
      await waitFor(row.id, "queued");
      await setCancellation(alertKey(row.id), mode);
      compatibility.push(row);
    }
    const claimed = await submitAndFind("Worker already claimed the alert");
    await waitFor(claimed.id, "queued");
    await settle(alertKey(claimed.id), "uncertain");
    // This sixth managed cancellation must run while the first alert is
    // still awaiting lease expiry, even though it has an orphaned claim too.
    const platformQueued = await submitAndFind("Already queued before opt-out");
    await waitFor(platformQueued.id, "queued");
    await db.query(`
      UPDATE response_deliveries SET alert_claim_token = $1, alert_claim_expires_at = now() + interval '1 minute'
      WHERE response_id = $2 AND kind = 'alert'
    `, [randomUUID(), platformQueued.id]);
    const [legacy] = (await db.query(`
      INSERT INTO responses (form_id, schema_snapshot, answers)
      SELECT form_id, schema_snapshot, answers FROM responses WHERE id = $1 RETURNING id
    `, [accepted.id])).rows;
    await db.query(`
      INSERT INTO response_deliveries (response_id, form_id, kind, status)
      VALUES ($1, $2, 'alert', 'uncertain')
    `, [legacy.id, form.id]);
    await json(await perform({ action: "alert-disable" }, other), 404);
    assert.equal((await ledger()).filter(row => row.method === "DELETE").length, 0);
    await page.reload();
    await switched(true); await alerts.press("Space"); await switched(false);
    await page.reload(); await switched(false);
    await waitFor(unretired.id, "cancelled");
    await waitFor(platformQueued.id, "cancelled");
    const queuedAttempts = (await ledger()).filter(row => row.key === alertKey(platformQueued.id));
    assert.equal(queuedAttempts.filter(row => row.method === "POST").length, 1);
    assert.ok(queuedAttempts.some(row => row.method === "DELETE"), "Opt-out directly reconciles the orphaned queued alert");
    const readyKeys = [platformQueued, claimed, ...compatibility].map(row => alertKey(row.id));
    const cancellationSent = async () => {
      const attempts = await ledger();
      return readyKeys.every(key => attempts.some(row => row.key === key && row.method === "DELETE"));
    };
    for (let i = 0; i < 30 && !await cancellationSent(); i++) await delay(100);
    assert.ok(await cancellationSent(), "All ready cancellations reach the provider before the unconfirmed lease expires");
    const { rows: [waiting] } = await db.query(`
      SELECT cancel_requested, alert_claim_expires_at > now() AS active FROM response_deliveries
      WHERE response_id = $1 AND kind = 'alert'
    `, [missing.id]);
    assert.deepEqual(waiting, { cancel_requested: true, active: true });
    assert.ok(!(await ledger()).some(row => row.key === alertKey(missing.id) && row.method === "DELETE"));
    await db.query(`
      UPDATE response_deliveries SET alert_claim_expires_at = now() - interval '1 second'
      WHERE response_id = $1 AND kind = 'alert'
    `, [missing.id]);
    for (let i = 0; i < 30 && !(await ledger()).some(row => row.key === alertKey(missing.id) && row.method === "DELETE"); i++) {
      await delay(100);
    }
    assert.ok((await ledger()).some(row => row.key === alertKey(missing.id) && row.method === "DELETE"),
      "The same opt-out reconciles the unconfirmed alert after its lease expires");
    await waitFor(claimed.id, "uncertain");
    await page.reload();
    await openRecent();
    await capture(page, "opt-out-phone");
    await waitFor(legacy.id, "uncertain");
    assert.equal((await alertState(legacy.id)).canCheckMail, false);
    await json(await perform({ action: "retry", responseId: legacy.id, kind: "alert" }), 409);
    await json(await perform({ action: "retry", responseId: platformQueued.id, kind: "alert" }), 409);

    for (const row of compatibility) {
      await check(row.id);
      assert.match((await waitFor(row.id, "queued")).detail, /may still go out/);
    }
    await setCancellation(alertKey(compatibility[0].id), "available");
    await check(compatibility[0].id);
    await waitFor(compatibility[0].id, "cancelled");
    await settle(alertKey(claimed.id), "accepted");
    await check(claimed.id);
    await waitFor(claimed.id, "accepted");
    const disabled = await submitAndFind("Response after opt-out");
    assert.equal(await alertState(disabled.id), undefined);
    await setMode("ok");
    await json(await perform({ action: "alert-start" }));
    await check(missing.id);
    assert.match((await waitFor(missing.id, "uncertain")).detail, /may still go out/);
    for (const row of [platformQueued, claimed, missing, ...compatibility]) {
      const attempts = (await ledger()).filter(attempt => attempt.key === alertKey(row.id));
      assert.equal(attempts.filter(attempt => attempt.method === "POST").length, 1);
      assert.ok(attempts.some(attempt => attempt.method === "DELETE"));
    }
    assert.equal((await ledger()).some(row => row.key === alertKey(legacy.id)), false);
    assert.equal(await page.getByText("Google Sheets", { exact: false }).count(), 0, "Google Sheets stays hidden until it can be connected");
    const connection = { spreadsheetId: "fictional-spreadsheet-1234", sheetId: 7, title: "Fold responses", fields: [{ id: question, label: "Your question", type: "short_text" }] };
    const storedSheet = async () => (await db.query("SELECT sheets FROM response_settings WHERE form_id = $1", [form.id])).rows[0].sheets;
    await db.query("UPDATE response_settings SET sheets = $1 WHERE form_id = $2", [{ connection }, form.id]);
    await page.reload();
    const paused = page.getByRole("group", { name: "Google Sheets is paused", exact: true });
    await paused.getByText("The connection is kept.", { exact: false }).waitFor();
    assert.ok((await paused.getByRole("link", { name: "Open spreadsheet", exact: true }).getAttribute("href")).includes(connection.spreadsheetId));
    await capture(page, "sheets-paused-phone");
    await paused.getByRole("button", { name: "Disconnect", exact: true }).click();
    const leaving = page.getByRole("alertdialog", { name: "Disconnect Google Sheets?", exact: true });
    await leaving.getByRole("button", { name: "Cancel", exact: true }).click();
    await leaving.waitFor({ state: "hidden" });
    assert.deepEqual(await storedSheet(), { connection }, "Seeing the notice or cancelling keeps the connection");
    await paused.getByRole("button", { name: "Disconnect", exact: true }).click();
    await leaving.getByRole("button", { name: "Disconnect", exact: true }).click();
    await leaving.waitFor({ state: "hidden" });
    await paused.waitFor({ state: "hidden" });
    assert.deepEqual(await storedSheet(), {});
    assert.equal((await perform({ action: "sheets-start" })).status(), 409);
    assert.equal((await json(await owner.request.get(formPath + "/responses"))).length, 15);

    await setMode("drop");
    const interrupted = await submitAndFind("Opt out while a receipt lookup is pending");
    const interruptedKey = alertKey(interrupted.id);
    await waitFor(interrupted.id, "uncertain");
    await waitForClaimRelease(db, interrupted.id);
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === interruptedKey).length, 1);
    await setMode("ok");
    const statusGate = mail + "/fixture/alert-gates/status";
    assert.equal((await fetch(statusGate, { method: "PUT", body: JSON.stringify({ key: interruptedKey }) })).status, 204);
    const checking = check(interrupted.id);
    void checking.catch(() => {});
    let disabling;
    try {
      await waitForGate(statusGate);
      await db.query("BEGIN");
      try {
        await db.query("SELECT form_id FROM response_settings WHERE form_id = $1 FOR UPDATE", [form.id]);
        disabling = owner.request.post(settingsPath, { headers, data: { action: "alert-disable" }, timeout: 6000 }).then(response => json(response));
        void disabling.catch(() => {});
        const waiting = AbortSignal.timeout(2500);
        async function waitForBlockedStatement(queryPattern) {
          for (;;) {
            await db.query("SELECT pg_stat_clear_snapshot()");
            const [{ blocked }] = (await db.query(`
              SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database()
                AND wait_event_type = 'Lock' AND query ILIKE $1) AS blocked
            `, [queryPattern])).rows;
            if (blocked) return;
            await delay(25, undefined, { signal: waiting });
          }
        }
        await waitForBlockedStatement("insert into %response_settings%");
        assert.equal((await fetch(statusGate, { method: "DELETE" })).status, 204);
        await waitForBlockedStatement("select %response_settings%for update%");
        assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === interruptedKey).length, 1,
          "A retry cannot start its POST while final authorization waits for opt-out");
      } finally {
        await db.query("ROLLBACK");
      }
      await disabling;
    } finally {
      assert.equal((await fetch(statusGate, { method: "DELETE" })).status, 204);
      await checking;
    }
    assert.equal((await ledger()).filter(row => row.method === "POST" && row.key === interruptedKey).length, 1,
      "Opt-out committed before final authorization prevents a new POST");
    assert.equal((await events(ownerEmail, alertSubject)).filter(row => row.key === interruptedKey).length, 0);
    console.log("FOLD_ALERT_CONCURRENCY_PASSED: unrelated workspace read, one logical send, and opt-out at final POST authorization");

    if (restartFile) {
      await json(await perform({ action: "alert-start" }));
      await setMode("drop");
      const dropped = await submitAndFind("Retry across app restart");
      const droppedKey = "fold-response-alert-" + dropped.id;
      for (let i = 0; i < 30 && !(await ledger()).some(row => row.key === droppedKey && row.method === "POST"); i++) await delay(100);
      assert.equal((await ledger()).filter(row => row.key === droppedKey && row.method === "POST").length, 1);
      const [job] = (await db.query("SELECT state,payload FROM mail_jobs WHERE key=$1", [droppedKey])).rows;
      assert.equal(job.state, "unconfirmed");
      assert.ok(job.payload && !job.payload.includes(dropped.id));
      await waitForClaimRelease(db, dropped.id);
      // Simulate a stopped worker after the original POST but before it
      // released its claim. Resume checks recovery after the claim expires.
      await db.query(`
        UPDATE response_deliveries SET alert_claim_token = $1, alert_claim_expires_at = now() + interval '1 hour'
        WHERE response_id = $2 AND kind = 'alert'
      `, [randomUUID(), dropped.id]);
      await setCancellation(alertKey(compatibility[1].id), "available");
      writeFileSync(restartFile, JSON.stringify({ settingsPath, key: droppedKey, responseId: dropped.id,
        cancelResponseId: compatibility[1].id,
        session: await owner.storageState(), ownerEmail, otherEmail }), { mode: 0o600 });
      handoff = true;
    }
    console.log("FOLD_MANAGED_DELIVERY_PASSED: signed receipts, owner scope, verification, protected link, rejection, expiry, malformed and uncertain outcomes, keyboard and opt-out");
    console.log("FOLD_ALERT_CANCELLATION_PASSED: ready queued alerts bypass active leases, expired claims reconcile, and compatibility and opt-out fences hold");
    console.log("FOLD_ALERT_ACTIONS_PASSED: ten viewport/state checks, 44px hit targets, Tab and Enter, touch and axe");
  } finally {
    await setMode("ok");
    if (!handoff) await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[ownerEmail, otherEmail]]);
    await db.end();
    await browser.close();
  }
}
(process.argv.includes("--resume") ? resume() : main()).catch(error => { console.error(error); process.exitCode = 1; });
