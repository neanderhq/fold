import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Client } from "pg";
import { require as requireTsx } from "tsx/cjs/api";
import { startNativeFixtures } from "./test-native-services.mjs";

const { GET, POST } = requireTsx("../app/api/forms/[[...path]]/route.ts", import.meta.url);
const { POST: signUp } = requireTsx("../app/api/auth/[...all]/route.ts", import.meta.url);
const { getDb } = requireTsx("../server/db.ts", import.meta.url);

const adminUrl = new URL(process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);
assert.ok(process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL
  && ["127.0.0.1", "localhost"].includes(adminUrl.hostname), "Use an explicitly disposable loopback PostgreSQL server.");

const database = "fold_summary_" + randomUUID().replaceAll("-", "");
const fixtureUrl = new URL(adminUrl);
fixtureUrl.pathname = "/" + database;
const admin = new Client({ connectionString: adminUrl.href });
const db = new Client({ connectionString: fixtureUrl.href });
const origin = "http://127.0.0.1:3000";
let created = false, connected = false, fixtures, pool, cookie;

function observeSummaries(pool) {
  const queries = [];
  pool.on("connect", client => {
    const query = client.query;
    client.query = function (...args) {
      const result = query.apply(this, args);
      if (!args[0]?.text?.includes("with matched_responses")) return result;
      const started = performance.now();
      return result.then(value => {
        queries.push({ client, rows: value.rows });
        return value;
      }, error => {
        queries.push({ client, code: error.code, elapsed: performance.now() - started });
        throw error;
      });
    };
  });
  return queries;
}

async function forms(path, expected = 200, authenticated = true) {
  const method = path.length ? "GET" : "POST";
  const request = new Request(origin + "/api/forms" + (path.length ? "/" + path.join("/") : ""), {
    method, headers: { origin, "content-type": "application/json", ...(authenticated ? { cookie } : {}) },
    body: method === "POST" ? "{}" : undefined,
  });
  const route = method === "POST" ? POST : GET;
  const context = { params: Promise.resolve({ path: new URL(request.url).pathname.split("/").slice(3) }) };
  const response = await route(request, context);
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${request.url}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

async function summary(id, query = "", expected = 200) {
  return forms([id, "summary" + query], expected);
}

async function expectTooLarge(id) {
  const rejected = await summary(id, "", 400);
  assert.equal(rejected.code, "SUMMARY_SIZE");
  assert.match(rejected.error, /Narrow the date range or search filter/);
}

try {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  created = true;
  await db.connect();
  connected = true;
  fixtures = await startNativeFixtures();
  Object.assign(process.env, fixtures.environment, { DATABASE_URL: fixtureUrl.href, FOLD_APP_URL: origin });
  await promisify(execFile)(process.execPath, [".neander/migrate.mjs"], { timeout: 60_000 });

  pool = getDb().$client;
  const queries = observeSummaries(pool);
  const signup = await signUp(new Request(origin + "/api/auth/sign-up/email", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Fictional summary owner", email: database + "@example.invalid", password: randomUUID() }),
  }));
  assert.equal(signup.status, 200);
  cookie = signup.headers.getSetCookie().find(value => value.startsWith("fold.session="))?.split(";")[0];
  assert.ok(cookie, "Authenticated owner must have a session cookie");

  const { id } = await forms([], 201);
  await forms([id, "summary"], 401, false);
  assert.deepEqual(await summary(id), []);

  const options = ["__proto__", ...Array.from({ length: 47 }, (_, index) => `Choice ${index + 1}`), "Unselected"];
  const choice = { id: randomUUID(), type: "multi_choice", label: "Current choices", required: false, options };
  const rating = { id: randomUUID(), type: "rating", label: "Current rating", required: false, max: 5 };
  const snapshot = { title: "Fictional survey", blocks: [choice, rating] };
  const combinations = Array.from({ length: 512 }, (_, index) => ({
    [choice.id]: options.slice(0, 9).filter((_, bit) => (index & (1 << bit)) !== 0),
    ...(index < 3 ? { [rating.id]: index < 2 ? 5 : 2 } : {}),
  }));
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
    SELECT $1, $2::jsonb, answer, '2026-02-01T12:00:00Z'
    FROM jsonb_array_elements($3::jsonb) AS samples(answer)`, [id, snapshot, JSON.stringify(combinations)]);
  const earlier = { ...choice, label: "Earlier choices", options: ["Earlier A", "Earlier B"] };
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
    VALUES ($1, $2, $3, '2026-01-01T12:00:00Z')`, [id, { question: earlier }, { [choice.id]: ["Earlier B"] }]);

  const all = await summary(id);
  assert.equal(all.length, 3);
  const byLabel = label => all.find(row => row.label === label);
  const current = byLabel(choice.label);
  assert.equal(current.responses, 512);
  assert.equal(current.answered, 511);
  assert.deepEqual(current.options, options.map((label, index) => ({ label, count: index < 9 ? 256 : 0 })));
  assert.deepEqual(byLabel(earlier.label).options, [{ label: "Earlier A", count: 0 }, { label: "Earlier B", count: 1 }]);
  const rated = byLabel(rating.label);
  assert.equal(rated.responses, 512);
  assert.equal(rated.answered, 3);
  assert.equal(rated.average, 4);
  assert.deepEqual(rated.options.map(option => option.count), [0, 1, 0, 0, 2]);
  const databaseRows = queries.at(-1).rows;
  assert.equal(databaseRows.length, 3, "PostgreSQL must return one row per historical question definition");
  assert.equal(Object.keys(databaseRows.find(row => row.question.label === choice.label).option_counts).length, 9);
  assert.deepEqual(await summary(id, "?from=2026-02-01"), [current, rated]);
  assert.deepEqual(await summary(id, "?q=Earlier%20B"), [byLabel(earlier.label)]);

  // A legacy snapshot with no summary question supplies the 10,001st match.
  // The broad request stays within the question-answer, option and byte budgets.
  const { id: volumeId } = await forms([], 201);
  const single = { ...choice, type: "single_choice", options: ["Yes", "No"] };
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
    SELECT $1::uuid, $2::jsonb, $3::jsonb, '2026-02-01T12:00:00Z'::timestamptz FROM generate_series(1,10000)
    UNION ALL SELECT $1, $4::jsonb, '{}'::jsonb, '2026-01-01T12:00:00Z'`,
  [volumeId, { question: single }, { [single.id]: "Yes" }, { question: { ...single, type: "short_text" } }]);
  await expectTooLarge(volumeId);
  assert.deepEqual(queries.at(-1).rows.map(row => [row.too_large, row.question]), [[true, null]]);
  const [narrowed] = await summary(volumeId, "?from=2026-02-01");
  assert.equal(narrowed.responses, 10_000);
  assert.equal(narrowed.answered, 10_000);
  assert.deepEqual(narrowed.options, [{ label: "Yes", count: 10_000 }, { label: "No", count: 0 }]);

  const { id: answersId } = await forms([], 201);
  const secondChoice = { ...single, id: randomUUID(), label: "Second choice" };
  await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
    SELECT $1, $2::jsonb, $3::jsonb, CASE WHEN n = 1 THEN '2026-01-01T12:00:00Z'::timestamptz
      ELSE '2026-02-01T12:00:00Z'::timestamptz END
    FROM generate_series(1,5001) AS samples(n)`,
  [answersId, { blocks: [single, secondChoice] }, { [single.id]: "Yes", [secondChoice.id]: "No" }]);
  await expectTooLarge(answersId);
  const filteredAnswers = await summary(answersId, "?from=2026-02-01");
  assert.deepEqual(filteredAnswers.map(row => [row.responses, row.answered, row.options.map(option => option.count)]),
    [[5000, 5000, [5000, 0]], [5000, 5000, [0, 5000]]]);

  // Unselected options count toward the output budget before answers are expanded.
  // The shorter multibyte history crosses only the byte budget.
  const longOptions = options.map(label => `${label} ${"界".repeat(190)}`);
  for (const [versionCount, historicalOptions] of [[101, options], [40, longOptions]]) {
    const { id: versionsId } = await forms([], 201);
    const versions = Array.from({ length: versionCount }, (_, index) => ({
      question: { ...choice, label: `Version ${index + 1}`, options: historicalOptions },
    }));
    await db.query(`INSERT INTO responses (form_id, schema_snapshot, answers, created_at)
      SELECT $1, snapshot, '{}'::jsonb, CASE WHEN n = 1 THEN '2026-02-01T12:00:00Z'::timestamptz
        ELSE '2026-01-01T12:00:00Z'::timestamptz END
      FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS history(snapshot, n)`, [versionsId, JSON.stringify(versions)]);
    await expectTooLarge(versionsId);
    assert.deepEqual(queries.at(-1).rows.map(row => [row.too_large, row.question]), [[true, null]]);
    const [unanswered] = await summary(versionsId, "?from=2026-02-01");
    assert.equal(unanswered.responses, 1);
    assert.equal(unanswered.answered, 0);
    assert.deepEqual(unanswered.options, historicalOptions.map(label => ({ label, count: 0 })));
  }
  console.log("Owner summaries passed counts, historical definitions, database result bounds and narrowing.");

  const initialTimeout = (await pool.query("show statement_timeout")).rows[0].statement_timeout;
  // Hold a lock only in the isolated database so PostgreSQL cancels the real summary statement.
  await db.query("BEGIN");
  let unlock;
  const releaseLock = () => unlock ??= db.query("ROLLBACK");
  const watchdog = setTimeout(releaseLock, 12_000);
  try {
    await db.query("LOCK TABLE responses IN ACCESS EXCLUSIVE MODE");
    await expectTooLarge(id);
  } finally {
    clearTimeout(watchdog);
    await releaseLock();
  }
  const cancellation = queries.at(-1);
  assert.equal(cancellation.code, "57014");
  assert.ok(cancellation.elapsed >= 4500 && cancellation.elapsed < 9000, `Expected a 5s deadline, got ${cancellation.elapsed}ms`);
  assert.deepEqual(await summary(id), all);
  assert.equal(queries.at(-1).client, cancellation.client, "The affected pool client must serve the next summary");
  assert.equal((await pool.query("show statement_timeout")).rows[0].statement_timeout, initialTimeout);
  console.log(`PostgreSQL SQLSTATE 57014 after ${Math.round(cancellation.elapsed)}ms, HTTP 400 SUMMARY_SIZE, then HTTP 200 on the same pooled connection.`);
} finally {
  await pool?.end();
  if (connected) await db.end();
  if (created) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  await admin.end();
  await fixtures?.close();
}
