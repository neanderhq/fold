const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { Client } = require("pg");
const { chromium } = require("playwright");

const origin = process.env.FOLD_APP_URL;
const mail = process.env.FOLD_TEST_SES_ENDPOINT;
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
async function events(email, subject) {
  return (await (await fetch(mail + "/fixture/events")).json())
    .filter(item => item.message.to.includes(email) && item.message.subject === subject);
}

async function main() {
  const browser = await chromium.launch();
  const db = new Client({ connectionString: database });
  await db.connect();
  const run = randomUUID();
  const ownerEmail = `alerts-${run}@example.invalid`;
  const otherEmail = `elsewhere-${run}@example.invalid`;
  const owner = await browser.newContext({ baseURL: origin, viewport: { width: 375, height: 812 } });
  const other = await browser.newContext({ baseURL: origin });
  const visitor = await browser.newContext({ baseURL: origin });
  const headers = { origin };
  try {
    for (const [context, email] of [[owner, ownerEmail], [other, otherEmail]]) {
      await json(await context.request.post("/api/auth/sign-up/email", { headers, data: {
        email, name: "Workshop organizer", password: "Fictional alerts password!",
      } }));
    }
    const form = await json(await owner.request.post("/api/forms", { headers, data: {} }), 201);
    await json(await owner.request.post(`/api/forms/${form.id}/publish`, { headers, data: {} }));
    const formPath = `/api/forms/${form.id}`, publicPath = `/api/public/forms/${form.id}`, settingsPath = formPath + "/integrations";
    const question = form.draft.question.id;
    const settings = () => owner.request.get(settingsPath).then(jsonResponse => json(jsonResponse));
    const perform = (data, context = owner) => context.request.post(settingsPath, { headers, data });
    const submit = (value = "Fictional private answer") => visitor.request.post(publicPath, { data: { answers: { [question]: value } } });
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
    const status = page.getByRole("status", { name: "Alert status" });
    await page.getByRole("button", { name: "Send verification code" }).press("Enter");
    await status.getByText("Verification required").waitFor();
    const verify = await events(ownerEmail, "Verify your Fold alert address");
    assert.equal(verify.length, 1);
    const code = verify[0].message.text.match(/\b\d{8}\b/)[0];
    await page.getByLabel("Verification code").fill(code === "11111111" ? "22222222" : "11111111");
    await page.getByRole("button", { name: "Verify and enable alerts" }).press("Enter");
    await page.getByText("The verification code did not match.").waitFor();
    await db.query("UPDATE response_settings SET alert = jsonb_set(alert, '{challenge,expiresAt}', '0'::jsonb) WHERE form_id = $1", [form.id]);
    assert.equal((await perform({ action: "alert-confirm", code })).status(), 409);
    await db.query("UPDATE response_settings SET alert = jsonb_set(alert, '{requestAt}', '0'::jsonb) WHERE form_id = $1", [form.id]);
    await json(await perform({ action: "alert-start" }));
    const fresh = (await events(ownerEmail, "Verify your Fold alert address")).at(-1).message.text.match(/\b\d{8}\b/)[0];
    await page.reload();
    await page.getByLabel("Verification code").fill(fresh);
    await page.getByRole("button", { name: "Verify and enable alerts" }).press("Enter");
    await status.getByText("Alerts on").waitFor();
    await page.reload();
    await status.getByText("Alerts on").waitFor();

    assert.equal((await submit("")).status(), 400);
    assert.equal((await events(ownerEmail, "New Fold response")).length, 0);
    const accepted = await submitAndFind();
    await waitFor(accepted.id, "delivered");
    const firstAlert = (await events(ownerEmail, "New Fold response")).at(-1).message;
    assert.ok(firstAlert.text.includes(`/forms/${form.id}/responses?response=${accepted.id}`));
    assert.ok(!firstAlert.text.includes("Fictional private answer"));
    assert.equal((await visitor.request.get(formPath + "/responses/" + accepted.id)).status(), 401);
    assert.equal((await other.request.get(formPath + "/responses/" + accepted.id)).status(), 404);
    await json(await perform({ action: "retry", responseId: accepted.id, kind: "alert" }), 409);
    assert.equal((await events(ownerEmail, "New Fold response")).length, 1);

    await setMode("rejected");
    const failed = await submitAndFind("Another private response");
    await waitFor(failed.id, "failed");
    await page.reload();
    await page.getByText("Delivery failed", { exact: true }).waitFor();
    await capture(page, "rejection-phone");
    await setMode("ok");
    await page.getByRole("button", { name: "Retry delivery" }).press("Enter");
    await page.getByRole("button", { name: "Retry delivery" }).waitFor({ state: "hidden" });
    await waitFor(failed.id, "delivered");

    await setMode("lost");
    const lost = await submitAndFind("Answer still received");
    await waitFor(lost.id, "uncertain");
    for (let i = 0; i < 10 && (await events(ownerEmail, "New Fold response")).length < 4; i++) await delay(150);
    assert.equal((await events(ownerEmail, "New Fold response")).length, 4);
    await setMode("ok");
    await json(await perform({ action: "retry", responseId: lost.id, kind: "alert" }), 409);
    assert.equal((await events(ownerEmail, "New Fold response")).length, 4);
    await page.reload();
    await page.getByText("Send unconfirmed", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Retry delivery" }).count(), 0);
    await capture(page, "unconfirmed-phone");
    await page.getByRole("button", { name: "Disable alerts" }).press("Enter");
    await status.getByText("Alerts off").waitFor();
    await page.reload();
    await status.getByText("Alerts off").waitFor();
    const disabled = await submitAndFind("Response after opt-out");
    assert.equal(await alertState(disabled.id), undefined);
    await page.getByRole("status", { name: "Sheets status" }).getByText("Google Sheets sync paused").waitFor();
    assert.equal((await perform({ action: "sheets-start" })).status(), 409);
    assert.equal((await json(await owner.request.get(formPath + "/responses"))).length, 4);
    console.log("FOLD_MANAGED_DELIVERY_PASSED: isolated SES inbox, owner scopes, verified opt-in, private links, confirmed rejection/retry, unknown no replay, phone/keyboard, Sheets paused");
  } finally {
    await setMode("ok");
    await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[ownerEmail, otherEmail]]);
    await db.end();
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
