import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

test("public submission and alert budgets", async t => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl && databaseUrl === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);
  const database = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname));
  assert.match(database.pathname, /^\/fold_submission_limits_[a-f0-9]{12}$/);
  assert.ok(process.env.FOLD_APP_URL && process.env.FOLD_APP_SECRET);

  const root = new URL("../", import.meta.url).href;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return nextResolve(new URL(specifier.slice(2) + ".ts", root).href, context);
    if (specifier.startsWith(".") && context.parentURL?.startsWith(root) && !context.parentURL.includes("/node_modules/") && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(new URL(specifier + ".ts", context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  } });
  const { endpoint, json } = await import("../server/http.ts");
  const { getDb } = await import("../server/db.ts");
  const { recordPublicResponse } = await import("../server/response-delivery.ts");
  const { GET, POST } = await import("../app/api/public/forms/[id]/route.ts");
  const pool = getDb().$client;
  const field = { id: randomUUID(), label: "Feedback", type: "short_text", required: true };
  const schema = { title: "Feedback", blocks: [field] };
  const sheets = { connection: { spreadsheetId: "fixture", sheetId: 1, title: "Feedback", fields: [field] } };
  const access = {
    shareWith: "sheets@example.invalid",
    getAccessToken: async () => { throw new Error("Delivery should only be queued"); },
  };
  const previousLimit = process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE;
  t.after(async () => {
    if (previousLimit === undefined) delete process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE;
    else process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = previousLimit;
    hooks.deregister();
    await pool.end();
  });

  async function createWorkspace() {
    const owner = randomUUID();
    const email = owner + "@example.invalid";
    await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [owner, "Reviewer", email]);
    const { rows: [{ id }] } = await pool.query("INSERT INTO workspaces (owner_id) VALUES ($1) RETURNING id", [owner]);
    return { id, email };
  }

  async function createForm(workspace, alerts = false, withSheets = true) {
    const id = randomUUID();
    const alert = alerts ? { enabled: true, address: workspace.email } : {};
    await pool.query("INSERT INTO forms (id, workspace_id, draft, published, is_published) VALUES ($1, $2, $3, $3, true)", [id, workspace.id, schema]);
    await pool.query("INSERT INTO response_settings (form_id, sheets, alert) VALUES ($1, $2, $3)", [id, withSheets ? sheets : {}, alert]);
    return id;
  }

  const publicUrl = id => process.env.FOLD_APP_URL + "/api/public/forms/" + id;
  const context = id => ({ params: Promise.resolve({ id }) });
  async function revisionFor(id) {
    const response = await GET(new Request(publicUrl(id)), context(id));
    assert.equal(response.status, 200);
    return (await response.json()).revision;
  }
  const submit = (id, answers = { [field.id]: "Fictional feedback" }) => endpoint(async () => {
    await recordPublicResponse(id, answers, await revisionFor(id), access);
    return json({ success: true }, 201);
  });

  async function assertTotals(id, responses, sheets, alerts = 0) {
    const { rows: [totals] } = await pool.query(`
      SELECT (SELECT count(*)::int FROM responses WHERE form_id = $1) AS responses,
        (SELECT count(*)::int FROM response_deliveries WHERE form_id = $1) AS deliveries,
        (SELECT count(*)::int FROM response_deliveries WHERE form_id = $1 AND kind = 'sheets') AS sheets,
        (SELECT count(*)::int FROM response_deliveries WHERE form_id = $1 AND kind = 'alert') AS alerts,
        (SELECT count(*)::int FROM mail_jobs JOIN responses ON responses.id = mail_jobs.response_id
          WHERE responses.form_id = $1) AS mail
    `, [id]);
    assert.deepEqual(totals, { responses, deliveries: sheets + alerts, sheets, alerts, mail: alerts });
  }

  await t.test("concurrent submissions respect each form's budget", async () => {
    process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = "2";
    const workspace = await createWorkspace();
    const first = await createForm(workspace);
    const second = await createForm(workspace);
    const invalid = await createForm(workspace);
    const results = await Promise.all([submit(first), submit(first), submit(first), submit(first), submit(second)]);
    assert.deepEqual(results.slice(0, 4).map(result => result.status).sort(), [201, 201, 429, 429]);
    assert.equal(results[4].status, 201);
    await assertTotals(first, 2, 2);
    await assertTotals(second, 1, 1);
    assert.equal((await submit(invalid, {})).status, 400);
    assert.equal((await submit(invalid, {})).status, 400);
    assert.equal((await submit(invalid)).status, 201);
    assert.equal((await submit(invalid)).status, 201);
    assert.equal((await submit(invalid)).status, 429);
    await assertTotals(invalid, 2, 2);
  });

  await t.test("forms share an alert budget within their workspace", async () => {
    process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = "20";
    const workspace = await createWorkspace();
    const first = await createForm(workspace, true);
    const second = await createForm(workspace, true);
    const separate = await createForm(await createWorkspace(), true);

    for (let index = 0; index < 19; index++) assert.equal((await submit(first)).status, 201);
    assert.equal((await submit(second)).status, 201);
    await assertTotals(second, 1, 1, 1);
    assert.equal((await submit(second)).status, 201);
    // The 21st alert says that more responses are coming in; after it, they arrive without one.
    await assertTotals(second, 2, 2, 2);
    assert.equal((await submit(first)).status, 201);
    await assertTotals(first, 20, 20, 19);
    const { rows: messages } = await pool.query("SELECT payload FROM mail_jobs JOIN responses ON responses.id = mail_jobs.response_id WHERE responses.form_id = $1", [second]);
    assert.equal(messages.length, 2);
    assert.equal((await submit(separate)).status, 201);
    await assertTotals(separate, 1, 1, 1);
  });

  await t.test("the public submission route charges only valid answers to the owning workspace", async () => {
    process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = "2";
    const workspace = await createWorkspace();
    const first = await createForm(workspace, false, false);
    const second = await createForm(workspace, false, false);
    const blocked = await createForm(workspace, false, false);
    const unrelated = await createForm(await createWorkspace(), false, false);
    const post = async (id, answers = { [field.id]: "Fictional feedback" }) => POST(new Request(
      publicUrl(id),
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers, revision: await revisionFor(id) }) },
    ), context(id));
    const key = "fold-rate:" + createHash("sha256").update(`public-submission:workspace:${workspace.id}`).digest("hex");
    // Leave two slots in the live window of this test's disposable database.
    await pool.query(`
      INSERT INTO verification (id, identifier, value, expires_at)
      VALUES ($1, $1, '1198', timezone('UTC', CURRENT_TIMESTAMP) + INTERVAL '1 minute')
      ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
    `, [key]);

    assert.equal((await post(first, {})).status, 400);
    assert.equal((await post(first, {})).status, 400);
    await assertTotals(first, 0, 0);
    assert.equal((await post(first)).status, 201);
    assert.equal((await post(second)).status, 201);
    assert.equal((await post(blocked)).status, 429);
    assert.equal((await post(unrelated)).status, 201);
    await assertTotals(first, 1, 0);
    await assertTotals(second, 1, 0);
    await assertTotals(blocked, 0, 0);
    await assertTotals(unrelated, 1, 0);
  });
});
