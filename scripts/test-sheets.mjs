import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";

// Inject the grant at the application boundary. The built Neander runtime has
// no grant, and no environment variable can enable this fictional one.
const origin = process.env.FOLD_APP_URL;
const databaseUrl = process.env.DATABASE_URL;
assert.equal(databaseUrl, process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);
for (const url of [origin, databaseUrl]) {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(url).hostname), "Use disposable loopback fixtures.");
}

const root = new URL("../", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) return nextResolve(new URL(specifier.slice(2) + ".ts", root).href, context);
  if (specifier.startsWith(".") && context.parentURL?.startsWith(root) && !context.parentURL.includes("/node_modules/") && !/\.[a-z]+$/i.test(specifier)) {
    return nextResolve(new URL(specifier + ".ts", context.parentURL).href, context);
  }
  return nextResolve(specifier, context);
} });

const { formsApi } = await import("../server/forms-api.ts");
const { getDb } = await import("../server/db.ts");
const { dispatchDelivery, recordPublicResponse } = await import("../server/response-delivery.ts");
const pool = getDb().$client;
const fixture = { shareWith: "fold-sheets@example.invalid", getAccessToken: async () => "fictional-sheets-grant" };
const spreadsheetId = "fold-fictional-spreadsheet";
const otherSpreadsheet = "fold-separate-spreadsheet";
const sheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`;
const values = row => row.values.map(cell => {
  assert.deepEqual(Object.keys(cell.userEnteredValue), ["stringValue"]);
  return cell.userEnteredValue.stringValue;
});
let proof, tab, header, mode = "normal", providerRequests = 0;
const storedRows = [], markers = new Set();
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (["127.0.0.1", "localhost"].includes(url.hostname)) return realFetch(input, options);
  assert.ok(url.href.startsWith(sheetUrl), "The fixture intercepts every Sheets call.");
  const request = new Request(input, options);
  assert.equal(request.headers.get("authorization"), "Bearer fictional-sheets-grant");
  providerRequests++;
  if (mode === "forbidden") return Response.json({}, { status: 403 });
  const suffix = url.href.slice(sheetUrl.length);
  if (suffix.startsWith("/values/")) {
    const range = decodeURIComponent(suffix.slice(8));
    if (range === "'Fold setup'!A1") return Response.json({ values: [[proof ?? ""]] });
    if (tab && range === `'${tab.title}'!1:1`) return Response.json({ values: [header] });
    if (mode === "lost-write") return Response.json({}, { status: 503 });
    if (markers.has(range)) return Response.json({ values: [[header[0]]] });
    return Response.json({}, { status: 404 });
  }
  assert.equal(suffix, ":batchUpdate");
  const { requests } = await request.json();
  assert.equal(requests.length, 2);
  if (requests[0].addSheet) {
    if (tab) return Response.json({}, { status: 400 });
    tab = requests[0].addSheet.properties;
    assert.equal(requests[1].updateCells.start.sheetId, tab.sheetId);
    header = values(requests[1].updateCells.rows[0]);
    if (mode === "lost-setup") throw new Error("Created tab; acknowledgment lost.");
    return Response.json({ replies: [{}, {}] });
  }
  const marker = requests[0].addNamedRange.namedRange;
  const append = requests[1].appendCells;
  assert.equal(marker.range.sheetId, tab.sheetId);
  assert.equal(append.sheetId, tab.sheetId);
  if (markers.has(marker.name)) return Response.json({}, { status: 400 });
  const row = values(append.rows[0]);
  assert.equal(marker.namedRangeId, row[0].replaceAll("-", ""));
  assert.equal(marker.name, "fold_response_" + marker.namedRangeId);
  storedRows.push(row);
  markers.add(marker.name);
  if (mode === "lost-write") throw new Error("Committed row; acknowledgment lost.");
  return Response.json({ replies: [{}, {}] });
};

const emails = [`sheets-owner-${randomUUID()}@example.invalid`, `sheets-other-${randomUUID()}@example.invalid`];
async function signup(email) {
  const response = await fetch(origin + "/api/auth/sign-up/email", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Fictional Sheets reviewer", email, password: "Fictional Fold sheets password!" }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.getSetCookie()[0].split(";")[0];
}

const field = { id: randomUUID(), type: "short_text", label: "Selected answer", required: true };
const privateField = { id: randomUUID(), type: "short_text", label: "Only in Fold", required: true };
const schema = { title: "Fictional delivery test", blocks: [field, privateField] };
const answer = { [field.id]: "=literal-value", [privateField.id]: "Never send this value" };
try {
  const owner = await signup(emails[0]), other = await signup(emails[1]);
  async function request(path, { as = owner, body, method = body === undefined ? "GET" : "POST", access = fixture, status = 200 } = {}) {
    const headers = { origin, ...(as ? { cookie: as } : {}) };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await formsApi(new Request(origin + "/api/forms/" + path.join("/"), {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), path, access);
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  }
  const { id } = await request([], { body: {}, status: 201 });
  const settingsPath = [id, "integrations"], get = opts => request(settingsPath, opts);
  const act = (action, data = {}, opts = {}) => get({ ...opts, body: { action, ...data } });
  const setup = (file, opts) => act("sheets-connect", { spreadsheet: file, fieldIds: [field.id] }, opts);
  let revision;
  const publish = async next => {
    await request([id], { method: "PATCH", body: next });
    await request([id, "publish"], { body: {} });
    const response = await fetch(origin + "/api/public/forms/" + id);
    assert.equal(response.status, 200);
    ({ revision } = await response.json());
  };
  await get({ as: other, status: 404 });
  await get({ as: null, status: 401 });
  await act("sheets-start", {}, { as: other, status: 404 });
  await act("sheets-start", {}, { status: 409 });
  await publish(schema);
  const historical = await recordPublicResponse(id, answer, revision, fixture);
  assert.deepEqual(historical.kinds, []);
  await act("sheets-start", {}, { access: null, status: 409 });
  await get({ access: null }).then(view => {
    assert.equal(view.sheets.shareWith, null);
    assert.deepEqual(view.sheets.publishedFields, []);
  });
  await act("sheets-start");
  await act("sheets-start");
  const pending = (await get()).sheets;
  assert.deepEqual(pending.publishedFields, schema.blocks.map(({ id, type, label }) => ({ id, type, label })));
  assert.equal(pending.shareWith, fixture.shareWith);
  assert.match(pending.code, /^fold-[a-f0-9]{32}$/);
  assert.equal((await get({ access: null })).sheets.code, null);
  proof = "wrong code";
  await setup(spreadsheetId, { status: 422 });
  assert.equal(tab, undefined);
  await act("sheets-connect", { spreadsheet: "https://not-google.invalid/spreadsheets/d/" + spreadsheetId, fieldIds: [field.id] }, { status: 400 });
  await act("sheets-connect", { spreadsheet: spreadsheetId, fieldIds: [field.id, field.id] }, { status: 400 });
  proof = pending.code;
  mode = "lost-setup";
  await setup(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`);
  mode = "normal";
  const connection = (await get()).sheets.connection;
  assert.equal(connection.spreadsheetId, spreadsheetId);
  assert.deepEqual(connection.fields, [{ id: field.id, label: field.label, type: field.type }]);
  assert.equal((await get({ access: null })).sheets.connection.sheetId, tab.sheetId);
  await setup(otherSpreadsheet, { status: 409 });
  assert.deepEqual(header, ["Response ID", "Submitted (UTC)", "Selected answer"]);
  assert.equal(storedRows.length, 0); // No historical backfill.

  await assert.rejects(recordPublicResponse(id, {}, revision, fixture));
  const saved = await recordPublicResponse(id, answer, revision, fixture);
  assert.deepEqual(saved.kinds, ["sheets"]);
  assert.equal(await dispatchDelivery(id, saved.responseId, "sheets", fixture), "delivered");
  const record = await request([id, "responses", saved.responseId]);
  assert.deepEqual(record.answers, answer);
  assert.deepEqual(storedRows, [[saved.responseId, record.createdAt, answer[field.id]]]);
  await act("retry", { kind: "sheets", responseId: saved.responseId }, { status: 409 });

  mode = "lost-write";
  const lost = await recordPublicResponse(id, answer, revision, fixture);
  assert.equal(await dispatchDelivery(id, lost.responseId, "sheets", fixture), "failed");
  assert.equal(storedRows.length, 2);
  mode = "normal";
  const retries = await Promise.all(
    [1, 2].map(() => formsApi(new Request(origin + "/api/forms/" + settingsPath.join("/"), {
      method: "POST", headers: { origin, cookie: owner, "content-type": "application/json" },
      body: JSON.stringify({ action: "retry", kind: "sheets", responseId: lost.responseId }),
    }), settingsPath, fixture)),
  );
  assert.deepEqual(retries.map(result => result.status).sort(), [200, 409]);
  assert.equal(storedRows.filter(row => row[0] === lost.responseId).length, 1);

  mode = "forbidden";
  const denied = await recordPublicResponse(id, answer, revision, fixture);
  assert.equal(await dispatchDelivery(id, denied.responseId, "sheets", fixture), "failed");
  assert.deepEqual((await request([id, "responses", denied.responseId])).answers, answer);
  mode = "normal";
  await act("retry", { kind: "sheets", responseId: denied.responseId }, { as: other, status: 404 });
  assert.equal((await act("retry", { kind: "sheets", responseId: denied.responseId })).status, "delivered");

  await publish({ ...schema, blocks: [{ ...field, label: "Renamed answer" }, privateField] });
  const renamed = await recordPublicResponse(id, answer, revision, fixture);
  assert.equal(await dispatchDelivery(id, renamed.responseId, "sheets", fixture), "delivered");
  assert.equal((await get()).sheets.connection.fields[0].label, "Selected answer");
  await publish({ ...schema, blocks: [privateField] });
  const removed = await recordPublicResponse(id, { [privateField.id]: answer[privateField.id] }, revision, fixture);
  const beforePaused = providerRequests;
  assert.equal(await dispatchDelivery(id, removed.responseId, "sheets", fixture), "failed");
  assert.equal(providerRequests, beforePaused);
  assert.match((await get()).sheets.mappingIssue, /removed or changed type/);

  const unconfigured = await recordPublicResponse(id, { [privateField.id]: answer[privateField.id] }, revision, null);
  assert.deepEqual(unconfigured.kinds, []);
  assert.equal(await dispatchDelivery(id, removed.responseId, "sheets", null), null);
  await act("retry", { kind: "sheets", responseId: removed.responseId }, { access: null, status: 409 });
  assert.equal(providerRequests, beforePaused);
  await act("sheets-disconnect", {}, { access: null });
  const disconnected = await get();
  assert.equal(disconnected.sheets.connection, null);
  assert.equal(disconnected.recent.find(item => item.responseId === removed.responseId).status, "cancelled");
  assert.equal(storedRows.length, 4);
  assert.deepEqual((await request([id, "responses", saved.responseId])).answers, answer);
  console.log("FOLD_SHEETS_PASSED: preserved setup, roles, literal fields, deduplicated retry, mapping lifecycle and paused behavior against disposable fixtures");
} finally {
  globalThis.fetch = realFetch;
  await pool.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [emails]);
  await pool.end();
}
