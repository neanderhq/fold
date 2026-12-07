import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

test("concurrent submissions respect each form's budget before creating delivery jobs", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl && databaseUrl === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(databaseUrl).hostname));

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
  const pool = getDb().$client;
  const owner = randomUUID(), formIds = [randomUUID(), randomUUID()];
  const field = { id: randomUUID(), label: "Feedback", type: "short_text", required: true };
  const schema = { title: "Feedback", blocks: [field] };
  const sheets = { connection: { spreadsheetId: "fixture", sheetId: 1, title: "Feedback", fields: [field] } };
  const access = {
    shareWith: "sheets@example.invalid",
    getAccessToken: async () => { throw new Error("Delivery should only be queued"); },
  };
  const previousLimit = process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE;
  process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = "2";
  try {
    await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [owner, "Reviewer", owner + "@example.invalid"]);
    const { rows: [workspace] } = await pool.query("INSERT INTO workspaces (owner_id) VALUES ($1) RETURNING id", [owner]);
    for (const id of formIds) {
      await pool.query("INSERT INTO forms (id, workspace_id, draft, published, is_published) VALUES ($1, $2, $3, $3, true)", [id, workspace.id, schema]);
      await pool.query("INSERT INTO response_settings (form_id, sheets) VALUES ($1, $2)", [id, sheets]);
    }
    const submit = id => endpoint(async () => {
      await recordPublicResponse(id, { [field.id]: "Fictional feedback" }, access);
      return json({ success: true }, 201);
    });
    const results = await Promise.all([submit(formIds[0]), submit(formIds[0]), submit(formIds[0]), submit(formIds[0]), submit(formIds[1])]);
    assert.deepEqual(results.slice(0, 4).map(result => result.status).sort(), [201, 201, 429, 429]);
    assert.equal(results[4].status, 201);
    for (const [id, count] of [[formIds[0], 2], [formIds[1], 1]]) {
      const { rows: [totals] } = await pool.query(`
        SELECT (SELECT count(*)::int FROM responses WHERE form_id = $1) AS responses,
          (SELECT count(*)::int FROM response_deliveries WHERE form_id = $1) AS deliveries
      `, [id]);
      assert.deepEqual(totals, { responses: count, deliveries: count });
    }
  } finally {
    if (previousLimit === undefined) delete process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE;
    else process.env.FOLD_FORM_SUBMISSIONS_PER_MINUTE = previousLimit;
    const keys = formIds.map(id => "fold-rate:" + createHash("sha256").update("public-submission:form:" + id).digest("hex"));
    await pool.query('DELETE FROM "user" WHERE id = $1', [owner]);
    await pool.query("DELETE FROM verification WHERE id = ANY($1::text[])", [keys]);
    await pool.end();
    hooks.deregister();
  }
});
