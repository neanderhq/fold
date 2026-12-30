import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

const origin = process.argv.find((argument) => argument.startsWith("--origin="))?.slice(9);
assert.ok(origin && ["127.0.0.1", "localhost"].includes(new URL(origin).hostname), "Use the existing local managed preview.");
const databaseUrl = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(databaseUrl.hostname) && process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL, "Cleanup requires the explicitly selected disposable loopback database.");
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const marker = randomUUID();
const emails = ["a", "b"].map((owner) => `builder-${owner}-${marker}@example.invalid`);
let checks = 0;
// Independent synthetic clients keep input/ownership cases separate from abuse tests.
const testAddressPrefix = randomUUID().slice(0, 4);
let requestSequence = 0;
async function request(path, { method = "GET", body, cookie, expected = 200, requestOrigin = origin } = {}) {
  const response = await fetch(`${origin}${path}`, { method, headers: { "x-forwarded-for": `2001:db8:${testAddressPrefix}:${(++requestSequence).toString(16)}::1`, "Content-Type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text();
  assert.ok((Array.isArray(expected) ? expected : [expected]).includes(response.status), `${method} ${path}: expected ${expected}, got ${response.status}: ${JSON.stringify(data)}`); checks++;
  return { data, response };
}
async function signup(email) {
  const result = await request("/api/auth/sign-up/email", { method: "POST", body: { name: "Synthetic builder tester", email, password: `Builder-${marker}` } });
  return result.response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
}
try {
  const first = await signup(emails[0]);
  const second = await signup(emails[1]);
  const form = (await request("/api/forms", { method: "POST", cookie: first, body: {}, expected: 201 })).data;
  const secondForm = (await request("/api/forms", { method: "POST", cookie: second, body: {}, expected: 201 })).data;
  const path = `/api/forms/${form.id}`;
  const publicPath = `/api/public/forms/${form.id}`;
  const types = ["short_text", "long_text", "email", "number", "date", "single_choice", "multi_choice", "dropdown", "rating", "consent", "heading", "description"];
  const blocks = types.map((type) => ({ id: randomUUID(), type, label: `Original ${type}`, description: "Help text", required: !["heading", "description"].includes(type), ...(["single_choice", "multi_choice", "dropdown"].includes(type) ? { options: ["One", "Two"] } : {}), ...(type === "rating" || type === "number" ? { min: 1, max: 5 } : {}) }));
  const draft = { title: "All-fields synthetic feedback", description: "Synthetic demonstration", confirmation: "Thanks for the feedback!", logoUrl: "https://example.invalid/logo.png", blocks };
  const validAnswers = Object.fromEntries(blocks.slice(0, 10).map((block) => [block.id, ({ short_text: '=SUM(1,2)\n"Quoted", text', long_text: "Long fictional answer", email: "synthetic@example.invalid", number: 2.5, date: "2024-02-29", single_choice: "One", multi_choice: ["One", "Two"], dropdown: "Two", rating: 5, consent: true })[block.type]]));
  await request(path, { method: "PATCH", cookie: first, body: draft });
  await request(`${path}/publish`, { method: "POST", cookie: first, body: {} });
  const { revision, ...published } = (await request(publicPath)).data;
  assert.deepEqual(published, draft); checks++;
  for (const [type, value] of [["short_text", 2], ["long_text", "x".repeat(10001)], ["email", "not-email"], ["number", "NaN"], ["date", "2026-02-29"], ["single_choice", "Unknown"], ["multi_choice", ["One", "One"]], ["dropdown", "Unknown"], ["rating", 2.5], ["consent", false]]) {
    const block = blocks.find((item) => item.type === type);
    await request(publicPath, { method: "POST", body: { revision, answers: { ...validAnswers, [block.id]: value } }, expected: 400 });
    const missing = { ...validAnswers }; delete missing[block.id];
    await request(publicPath, { method: "POST", body: { revision, answers: missing }, expected: 400 });
  }
  for (const invalid of [{ ...draft, blocks: [] }, { ...draft, blocks: [blocks[0], blocks[0]] }, { ...draft, logoUrl: "javascript:alert(1)" }, { ...draft, blocks: [{ ...blocks[5], options: ["Duplicate", "Duplicate"] }] }, { ...draft, blocks: [{ ...blocks[3], min: 5, max: 1 }] }]) await request(path, { method: "PATCH", body: invalid, cookie: first, expected: 400 });
  for (const block of blocks.slice(0, 10)) await request(publicPath, { method: "POST", body: { revision, answers: { ...validAnswers, [block.id]: null } }, expected: 400 });
  await request(publicPath, { method: "POST", body: { revision, answers: { ...validAnswers, [blocks[10].id]: "Injected content answer" } }, expected: 400 });
  await request(publicPath, { method: "POST", body: { revision, answers: validAnswers, schemaSnapshot: draft }, expected: 400 });
  await request(publicPath, { method: "POST", body: { revision, answers: validAnswers }, expected: 201 });
  const initial = (await request(`${path}/responses?page=1`, { cookie: first })).data;
  const original = initial.records[0];
  assert.equal(initial.total, 1); assert.deepEqual(original.schemaSnapshot, draft); assert.deepEqual(original.answers, validAnswers); checks += 3;
  for (const action of ["duplicate", "archive", "restore", "rename", "publish", "unpublish"]) {
    await request(`${path}/${action}`, { method: "POST", cookie: second, body: action === "rename" ? { title: "Stolen" } : {}, expected: 404 });
    await request(`${path}/${action}`, { method: "POST", body: {}, expected: 401 });
    await request(`${path}/${action}`, { method: "POST", cookie: first, body: {}, requestOrigin: "https://attacker.invalid", expected: 403 });
  }
  for (const suffix of ["", "/responses?page=1", "/responses?q=fictional", `/responses/${original.id}`, "/export"]) {
    await request(`${path}${suffix}`, { cookie: second, expected: 404 });
    await request(`${path}${suffix}`, { expected: 401 });
  }
  await request(`/api/forms/${secondForm.id}/responses/${original.id}`, { cookie: second, expected: 404 });
  const updated = { ...draft, title: "New title", blocks: [{ ...blocks[9], label: "Updated consent" }, ...blocks.slice(2, 9).reverse().map((block) => ({ ...block, label: `Updated ${block.type}` })), { id: randomUUID(), type: "short_text", label: "New optional question", required: false }] };
  const beforeEdit = (await request(path, { cookie: first })).data;
  const afterEdit = (await request(path, { method: "PATCH", cookie: first, body: updated })).data;
  await request(`${path}/publish`, { method: "POST", cookie: first, body: { expectedUpdatedAt: beforeEdit.updatedAt }, expected: 409 });
  assert.deepEqual((await request(publicPath)).data, { ...draft, revision }); checks++;
  await request(`${path}/publish`, { method: "POST", cookie: first, body: { expectedUpdatedAt: afterEdit.updatedAt } });
  const { revision: currentRevision } = (await request(publicPath)).data;
  const currentAnswers = { ...validAnswers }; delete currentAnswers[blocks[0].id]; delete currentAnswers[blocks[1].id];
  await request(publicPath, { method: "POST", body: { revision: currentRevision, answers: validAnswers }, expected: 400 });
  for (let index = 0; index < 23; index++) await request(publicPath, { method: "POST", body: { revision: currentRevision, answers: currentAnswers }, expected: 201 });
  const pageOne = (await request(`${path}/responses?page=1`, { cookie: first })).data;
  const pageTwo = (await request(`${path}/responses?page=2`, { cookie: first })).data;
  assert.equal(pageOne.total, 24); assert.equal(pageOne.records.length, 20); assert.equal(pageTwo.records.length, 4); assert.equal(new Set([...pageOne.records, ...pageTwo.records].map((record) => record.id)).size, 24); checks += 4;
  assert.deepEqual((await request(`${path}/responses/${original.id}`, { cookie: first })).data, original); checks++;
  const search = (await request(`${path}/responses?page=1&q=Long%20fictional`, { cookie: first })).data;
  assert.equal(search.total, 1); checks++;
  assert.equal((await request(`${path}/responses?page=1&q=Updated%20consent`, { cookie: first })).data.total, 0, "Search reads the answers, not the questions"); checks++;
  assert.equal((await request(`${path}/responses?page=1&q=%25`, { cookie: first })).data.total, 0); checks++;
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await request(`${path}/responses?page=1&from=${today}&to=${today}`, { cookie: first })).data.total, 24); checks++;
  assert.equal((await request(`${path}/responses?page=1&from=2099-01-01`, { cookie: first })).data.total, 0); checks++;
  for (const query of ["page=-1", "page=1.2", "page=1&from=2026-02-29", "page=1&from=2026-11-13&to=2026-11-12"]) await request(`${path}/responses?${query}`, { cookie: first, expected: 400 });
  const csv = await request(`${path}/export`, { cookie: first });
  assert.ok(csv.data.includes("Original short_text")); assert.ok(csv.data.includes("Updated consent")); assert.ok(csv.data.includes("'=SUM(1,2)")); assert.ok(csv.data.includes('""Quoted""')); checks += 4;
  const filteredCsv = (await request(`${path}/export?q=Long%20fictional`, { cookie: first })).data;
  assert.ok(!filteredCsv.includes("Updated consent")); checks++;
  const exportedIds = [];
  let nextBatch = `${path}/export?batch=7&from=${today}&to=${today}`;
  for (let pageIndex = 0; nextBatch; pageIndex++) {
    assert.ok(pageIndex < 4, "a batch must advance its cursor");
    const result = await request(nextBatch, { cookie: first });
    exportedIds.push(...Array.from(result.data.matchAll(/^"([0-9a-f-]{36})",/gm), match => match[1]));
    const link = result.response.headers.get("link");
    nextBatch = link?.match(/^<([^>]+)>; rel="next"$/)?.[1];
    if (link) assert.ok(nextBatch, "an export continuation must be a valid relative link");
  }
  assert.deepEqual(exportedIds.sort(), [...pageOne.records, ...pageTwo.records].map(record => record.id).sort());
  await request(`${path}/export?batch=7`, { cookie: second, expected: 404 });
  await request(`${path}/export?after=${original.id}`, { cookie: first, expected: 400 });

  // Exercise the list and export byte limits below their independent row limits.
  const bytesForm = (await request("/api/forms", { method: "POST", cookie: first, body: {}, expected: 201 })).data;
  const longQuestion = { id: randomUUID(), type: "long_text", label: "Fixture message", required: false };
  const byteSchema = { title: "Byte budget fixture", blocks: [longQuestion] };
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers)
    SELECT $1, $2::jsonb, jsonb_build_object($3::text, CASE WHEN n=1 THEN 'Kept byte fixture' ELSE repeat('界', 7000) END)
    FROM generate_series(1,900) n`, [bytesForm.id, JSON.stringify(byteSchema), longQuestion.id]);
  const responsesPath = `/api/forms/${bytesForm.id}/responses`;
  const listRejection = await request(responsesPath, { cookie: first, expected: 400 });
  assert.equal(listRejection.data.code, "RESPONSE_LIST_SIZE");
  assert.match(listRejection.data.error, /Narrow the date range or search filter/);
  const { total, records } = (await request(`${responsesPath}?page=1`, { cookie: first })).data;
  assert.equal(total, 900);
  assert.equal(records.length, 20);
  const narrowed = (await request(`${responsesPath}?q=Kept%20byte%20fixture`, { cookie: first })).data;
  assert.equal(narrowed.length, 1);
  assert.deepEqual(narrowed[0].answers, { [longQuestion.id]: "Kept byte fixture" });
  const detailPath = `${responsesPath}/${narrowed[0].id}`;
  assert.deepEqual((await request(detailPath, { cookie: first })).data, narrowed[0]);
  await request(responsesPath, { cookie: second, expected: 404 });
  await request(detailPath, { cookie: second, expected: 404 });
  console.log("RESPONSE_LIST_PASSED: HTTP 400 RESPONSE_LIST_SIZE, bounded page, filtered list, owned detail and foreign-owner HTTP 404");
  const byteRejection = await request(`/api/forms/${bytesForm.id}/export`, { cookie: first, expected: 400 });
  assert.match(JSON.stringify(byteRejection.data), /export is too large/);
  assert.match((await request(`/api/forms/${bytesForm.id}/export?q=Kept%20byte%20fixture`, { cookie: first })).data, /Kept byte fixture/);

  const cellsForm = (await request("/api/forms", { method: "POST", cookie: first, body: {}, expected: 201 })).data;
  const cellSchemas = Array.from({ length: 30 }, (_, index) => ({ title: `Column family ${index} only`, blocks: Array.from({ length: 30 }, (_, column) => ({ id: randomUUID(), type: "short_text", label: `Question ${column}`, required: false })) }));
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers)
    SELECT $1, schema, '{}'::jsonb FROM jsonb_array_elements($2::jsonb) version(schema) CROSS JOIN generate_series(1,20)`,
    [cellsForm.id, JSON.stringify(cellSchemas)]);
  const cellRejection = await request(`/api/forms/${cellsForm.id}/export`, { cookie: first, expected: 400 });
  assert.match(JSON.stringify(cellRejection.data), /export is too large/);
  const { rows: family } = await db.query("SELECT id FROM responses WHERE form_id=$1 AND schema_snapshot->>'title'='Column family 0 only'", [cellsForm.id]);
  assert.match((await request(`/api/forms/${cellsForm.id}/export?ids=${family.map(row => row.id).join(",")}`, { cookie: first })).data, /Column family 0 only/);
  // A logo chosen as a file: the owner sees it at once, visitors once the form that names it is published, and a copy gets its own.
  {
    const png = (end) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(end)]).toString("base64");
    const own = (await request("/api/forms", { method: "POST", cookie: first, body: {}, expected: 201 })).data, ownPath = `/api/forms/${own.id}`;
    for (const [options, expected] of [[{ cookie: second }, 404], [{}, 401], [{ cookie: first, requestOrigin: "https://attacker.invalid" }, 403]]) await request(`${ownPath}/logo`, { method: "POST", body: { logo: png("one") }, expected, ...options });
    for (const body of [{ logo: "bm90IGEgcGljdHVyZQ==" }, { logo: png("x".repeat(130 * 1024)) }, { logo: png("one"), more: 1 }]) await request(`${ownPath}/logo`, { method: "POST", cookie: first, body, expected: 400 });
    const add = async (end) => (await request(`${ownPath}/logo`, { method: "POST", cookie: first, body: { logo: png(end) }, expected: 201 })).data.logoUrl;
    const one = await add("one"), two = await add("two"); assert.notEqual(one, two); checks++;
    const seen = async (address, visitor, owner = 200) => { await request(address, { expected: visitor }); await request(address, { cookie: second, expected: visitor }); await request(address, { cookie: first, expected: owner }); };
    await seen(one, 404);
    await request(ownPath, { method: "PATCH", cookie: first, body: { ...own.draft, logoUrl: one } }); await seen(one, 404);
    await request(`${ownPath}/publish`, { method: "POST", cookie: first, body: {} }); await seen(one, 200);
    await request(ownPath, { method: "PATCH", cookie: first, body: { ...own.draft, logoUrl: two } }); await seen(one, 200); await seen(two, 404);
    const twin = (await request(`${ownPath}/duplicate`, { method: "POST", cookie: first, body: {}, expected: 201 })).data;
    assert.ok(twin.draft.logoUrl.includes(twin.id)); checks++; await seen(twin.draft.logoUrl, 404);
    await request(`${ownPath}/unpublish`, { method: "POST", cookie: first, body: {} }); await seen(one, 404);
    await request(one.replace(/.{64}$/, "0".repeat(64)), { cookie: first, expected: 404 });
    for (const id of [own.id, twin.id]) { await request(`/api/forms/${id}/archive`, { method: "POST", cookie: first, body: {} }); await request(`/api/forms/${id}`, { method: "DELETE", cookie: first, body: {} }); }
    await request(one, { cookie: first, expected: 404 });
  }
  const copy = (await request(`${path}/duplicate`, { method: "POST", cookie: first, body: {}, expected: 201 })).data;
  assert.notEqual(copy.id, form.id); assert.equal(copy.isPublished, false); assert.equal((await request(`/api/forms/${copy.id}/responses?page=1`, { cookie: first })).data.total, 0); checks += 3;
  const bulkSchema = { title: "Synthetic export-limit fixture", question: { id: randomUUID(), type: "short_text", label: "Fictional", required: false } };
  await db.query("INSERT INTO responses (form_id, schema_snapshot, answers) SELECT $1, $2::jsonb, '{}'::jsonb FROM generate_series(1,10001)", [copy.id, JSON.stringify(bulkSchema)]);
  await request(`/api/forms/${copy.id}/export`, { cookie: first, expected: 400 });
  assert.equal((await request(`/api/forms/${copy.id}/responses?page=1`, { cookie: first })).data.total, 10001); checks++;
  assert.equal((await request(`/api/forms/${copy.id}/responses?page=501`, { cookie: first })).data.records.length, 1); checks++;
  await request(`${path}/rename`, { method: "POST", cookie: first, body: { title: "Renamed draft only" } });
  assert.equal((await request(publicPath)).data.title, updated.title); checks++;
  await request(`${path}/archive`, { method: "POST", cookie: first, body: {} });
  await request(publicPath, { expected: 404 }); await request(publicPath, { method: "POST", body: { answers: currentAnswers }, expected: 404 });
  await request(`${path}/publish`, { method: "POST", cookie: first, body: {}, expected: 409 });
  await request(`${path}/restore`, { method: "POST", cookie: first, body: {} });
  await request(publicPath, { expected: 404 });
  assert.deepEqual((await request(`${path}/responses/${original.id}`, { cookie: first })).data, original); checks++;
  await request(`${path}/publish`, { method: "POST", cookie: first, body: {} });
  // Publishing again picks up the renamed draft, so the public form has a new revision.
  const { revision: renamedRevision } = (await request(publicPath)).data;
  assert.notEqual(renamedRevision, currentRevision); checks++;
  const race = await Promise.all([request(publicPath, { method: "POST", body: { revision: renamedRevision, answers: currentAnswers }, expected: [201, 404] }), request(`${path}/archive`, { method: "POST", cookie: first, body: {} })]);
  const expectedTotal = 24 + (race[0].response.status === 201 ? 1 : 0);
  assert.equal(race.length, 2); checks++;
  for (let index = 0; index < 3; index++) await request(publicPath, { method: "POST", body: { answers: currentAnswers }, expected: 404 });
  assert.equal((await request(`${path}/responses?page=1`, { cookie: first })).data.total, expectedTotal); checks++;
  await request(`${path}/restore`, { method: "POST", cookie: first, body: {} });
  await db.query("UPDATE forms SET draft=$1::jsonb WHERE id=$2", [JSON.stringify({ title: "Corrupted fixture", blocks: [{ ...blocks[5], options: [] }] }), form.id]);
  await request(`${path}/publish`, { method: "POST", cookie: first, body: {}, expected: 400 });
  await request(path, { method: "PATCH", cookie: first, body: updated });
  await request(`${path}/publish`, { method: "POST", cookie: first, body: {} });
  const unpublishRace = await Promise.all([request(publicPath, { method: "POST", body: { revision: currentRevision, answers: currentAnswers }, expected: [201, 404] }), request(`${path}/unpublish`, { method: "POST", cookie: first, body: {} })]);
  const finalTotal = expectedTotal + (unpublishRace[0].response.status === 201 ? 1 : 0);
  await request(publicPath, { method: "POST", body: { answers: currentAnswers }, expected: 404 });
  const largeDraft = {
    title: "Large synthetic draft",
    blocks: Array.from({ length: 30 }, () => ({ id: randomUUID(), type: "short_text", label: "Synthetic question", description: "Fictional fixture text. ".repeat(35), required: false })),
  };
  const largePublished = { ...largeDraft, title: "Large published snapshot" };
  const { rows: fixtures } = await db.query(`
    INSERT INTO forms (workspace_id, draft, published, archived, is_published, updated_at)
    SELECT workspace_id, $2::jsonb, $3::jsonb, n > 24, n <= 24,
      '2024-02-01T00:00:00.000123Z'::timestamptz
    FROM forms CROSS JOIN generate_series(1, 46) AS n WHERE id = $1
    RETURNING id, archived
  `, [form.id, JSON.stringify(largeDraft), JSON.stringify(largePublished)]);
  // The second owner's form sorts after the first owner's cursor, so ordering
  // alone cannot account for its absence in either continuation check.
  await db.query("UPDATE forms SET updated_at = '2024-01-01T00:00:00Z' WHERE id = $1", [secondForm.id]);
  const secondOwnersList = (await request("/api/forms?status=active", { cookie: second })).data;
  assert.deepEqual(secondOwnersList.records.map(item => item.id), [secondForm.id]); checks++;
  const firstPage = (await request("/api/forms?status=active", { cookie: first })).data;
  const archivedPage = (await request("/api/forms?status=archived", { cookie: first })).data;
  for (const [status, page, older] of [["active", firstPage, false], ["archived", archivedPage, true]]) {
    assert.equal(page.records.length, 20);
    assert.equal(page.nextCursor, page.records.at(-1).id);
    const lastPage = (await request(`/api/forms?status=${status}&after=${page.nextCursor}`, { cookie: first })).data;
    assert.equal(lastPage.nextCursor, null);
    assert.ok(lastPage.records.length > 0 && lastPage.records.length <= 20);
    const records = [...page.records, ...lastPage.records];
    const ids = records.map(item => item.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(!lastPage.records.some(item => item.id === secondForm.id), "Continuation must exclude the older form from the other workspace");
    assert.deepEqual(records.filter(item => item.title === largeDraft.title).map(item => item.id),
      fixtures.filter(item => item.archived === older).map(item => item.id).sort().reverse());
    for (const item of records) {
      assert.equal(item.archived, older);
      assert.deepEqual(Object.keys(item).sort(), ["archived", "createdAt", "description", "hasChanges", "id", "isPublished", "publicTitle", "responseCount", "title", "updatedAt"]);
    }
    checks += 9;
  }
  assert.equal(firstPage.records.find(item => item.id === form.id).responseCount, finalTotal);
  assert.ok(firstPage.records.some(item => item.title === largeDraft.title && item.isPublished && item.responseCount === 0));
  const foreignPage = (await request(`/api/forms?status=active&after=${firstPage.nextCursor}`, { cookie: second })).data;
  assert.deepEqual({ records: foreignPage.records, nextCursor: foreignPage.nextCursor }, { records: [], nextCursor: null }, "A foreign cursor must not page the caller's workspace");
  const wrongStatusPage = (await request(`/api/forms?status=archived&after=${firstPage.nextCursor}`, { cookie: first })).data;
  assert.deepEqual({ records: wrongStatusPage.records, nextCursor: wrongStatusPage.nextCursor }, { records: [], nextCursor: null });
  await request("/api/forms?after=invalid", { cookie: first, expected: 400 });
  await request("/api/forms?status=invalid", { cookie: first, expected: 400 });
  const fixturePath = `/api/forms/${firstPage.nextCursor}`;
  const detail = (await request(fixturePath, { cookie: first })).data;
  assert.deepEqual(detail.draft, largeDraft);
  assert.deepEqual(detail.published, largePublished);
  await request(fixturePath, { cookie: second, expected: 404 });
  checks += 6;
  console.log("FORMS_LIST_PASSED bounded summaries, active and archived continuation, workspace isolation, response counts, and full owner detail.");

  // Unfinished work is kept, two windows never overwrite each other, and deleting is owner-only and on purpose.
  const work = (await request("/api/forms", { method: "POST", cookie: first, body: {}, expected: 201 })).data, workPath = `/api/forms/${work.id}`;
  const question = { id: randomUUID(), type: "short_text", label: "Fictional name", required: true };
  const save = (draft, expectedUpdatedAt, expected = 200) => request(workPath, { method: "PATCH", cookie: first, body: { draft, expectedUpdatedAt }, expected });
  const complete = (await save({ title: "Safe changes", blocks: [question] }, work.updatedAt)).data;
  assert.equal(complete.unfinished, null);
  const halfway = (await save({ title: "Safe changes", description: "Typed after", blocks: [question, { ...question, id: randomUUID(), label: "" }] }, complete.updatedAt)).data;
  assert.equal(halfway.unfinished.description, "Typed after"); assert.equal(halfway.draft.blocks.length, 1);
  assert.equal((await request(`${workPath}/publish`, { method: "POST", cookie: first, body: {}, expected: 409 })).data.code, "UNFINISHED");
  assert.equal((await save({ title: "Older window", blocks: [question] }, complete.updatedAt, 409)).data.code, "CHANGED_ELSEWHERE");
  assert.deepEqual((await request(workPath, { cookie: first })).data.unfinished, halfway.unfinished);
  const finished = (await save({ title: "Safe changes", blocks: [question] }, halfway.updatedAt)).data;
  assert.equal(finished.unfinished, null);
  const live = (await request(`${workPath}/publish`, { method: "POST", cookie: first, body: { expectedUpdatedAt: finished.updatedAt } })).data;
  const listed = async () => (await request("/api/forms?status=active&q=safe%20changes", { cookie: first })).data.records.find(item => item.id === work.id);
  assert.equal((await listed()).hasChanges, false);
  await save({ title: "Safe changes, new name", blocks: [question] }, live.updatedAt);
  const waiting = await listed();
  assert.equal(waiting.hasChanges, true); assert.equal(waiting.publicTitle, "Safe changes"); checks += 9;

  // 03:30 UTC on 21 December is still 20 December in New York.
  await db.query("INSERT INTO responses (form_id, schema_snapshot, answers, created_at) SELECT id, published, $2::jsonb, moment::timestamptz FROM forms CROSS JOIN unnest($3::text[]) moment WHERE id=$1",
    [work.id, JSON.stringify({ [question.id]: "Late evening" }), ["2026-12-21T03:30:00Z", "2026-12-21T15:00:00Z"]]);
  const onDay = async (day, zone) => (await request(`${workPath}/responses?page=1&from=${day}&to=${day}&tz=${encodeURIComponent(zone)}`, { cookie: first })).data;
  assert.equal((await onDay("2026-12-20", "America/New_York")).total, 1); assert.equal((await onDay("2026-12-21", "UTC")).total, 2);
  await request(`${workPath}/responses?page=1&tz=Nowhere`, { cookie: first, expected: 400 }); checks += 3;

  const [one, two] = (await onDay("2026-12-21", "UTC")).records.map(record => record.id);
  await request(`${workPath}/responses/${one}`, { method: "DELETE", cookie: second, expected: 404 });
  await request(`${workPath}/responses`, { method: "DELETE", cookie: second, body: { ids: [one, two] }, expected: 404 });
  await request(`${path}/responses/${one}`, { method: "DELETE", cookie: first, expected: 404 });
  await request(`${workPath}/responses/${one}`, { method: "DELETE", cookie: first });
  assert.equal((await request(`${workPath}/responses`, { method: "DELETE", cookie: first, body: { ids: [one, two] } })).data.deleted, 1);
  await request(workPath, { method: "DELETE", cookie: first, expected: 409 });
  await request(`${workPath}/archive`, { method: "POST", cookie: first, body: {} });
  await request(workPath, { method: "DELETE", cookie: second, expected: 404 });
  await request(workPath, { method: "DELETE", cookie: first });
  await request(workPath, { cookie: first, expected: 404 }); checks += 9;
  console.log("SAFE_CHANGES_PASSED unfinished drafts, two windows, public name, local days and owner-only deletes.");

  const publicHeaders = (await request(`/f/${form.id}`)).response.headers;
  assert.ok(publicHeaders.get("content-security-policy")?.includes("frame-ancestors *")); assert.equal(publicHeaders.get("x-frame-options"), null); checks += 2;
  const privateHeaders = (await request("/api/health")).response.headers;
  assert.equal(privateHeaders.get("x-frame-options"), "DENY"); assert.ok(privateHeaders.get("content-security-policy")?.includes("frame-ancestors 'none'")); checks += 2;
  console.log(`BUILDER_PASSED ${checks} checks: all fields, validation, ownership, historical snapshots, lifecycle, filters, pagination, CSV and embedding headers.`);
} finally {
  await db.query('DELETE FROM "user" WHERE email=ANY($1::text[])', [emails]);
  await db.end();
}
