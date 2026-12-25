import assert from "node:assert/strict";
import test from "node:test";
import { require as requireTsx } from "tsx/cjs/api";

const { and, eq, gte, lt, sql } = requireTsx("drizzle-orm", import.meta.url);
const { PgDialect } = requireTsx("drizzle-orm/pg-core", import.meta.url);
const { parseAnswers, parseSchema } = requireTsx("../lib/form-schema.ts", import.meta.url);
const { exportResponses } = requireTsx("../server/response-export.ts", import.meta.url);
const { responses } = requireTsx("../server/schema.ts", import.meta.url);

const formId = "00000000-0000-4000-8000-000000000001";
const search = "%form%";
const filters = and(
  eq(responses.formId, formId),
  sql`(${responses.answers}::text ilike ${search} or ${responses.schemaSnapshot}::text ilike ${search})`,
  gte(responses.createdAt, new Date("2026-01-01T00:00:00.000Z")),
  lt(responses.createdAt, new Date("2026-01-02T00:00:00.000Z")),
);
const dialect = new PgDialect();

function countHistoricalColumns(records) {
  const fields = new Set();
  for (const { schemaSnapshot } of records) {
    for (const block of schemaSnapshot.blocks ?? [schemaSnapshot.question]) {
      if (block && block.type !== "heading" && block.type !== "description") {
        fields.add(JSON.stringify([block.id, block.label]));
      }
    }
  }
  return fields.size;
}

function exportFixture({ count, bytes, columns, records = [] }) {
  const calls = [];
  const historicalColumns = columns ?? countHistoricalColumns(records);
  const expectedPredicate = dialect.sqlToQuery(filters);
  const db = {
    transaction(run, config) {
      assert.deepEqual(config, { isolationLevel: "repeatable read", accessMode: "read only" });
      return run({
        async execute(query) {
          const { sql: statement, params } = dialect.sqlToQuery(query);
          const normalized = statement.replace(/\s+/g, " ");
          if (calls.length === 0) {
            calls.push("payload budget");
            const scope = dialect.sqlToQuery(sql`from ${responses} where ${filters} limit ${10_001}`);
            assert.match(normalized, /coalesce\(sum\(payload\.bytes\), 0\) as bytes from \(/);
            const payload = dialect.sqlToQuery(sql`select octet_length(${responses.schemaSnapshot}::text)::bigint + octet_length(${responses.answers}::text) as bytes`).sql;
            assert.ok(normalized.includes(`${payload} ${scope.sql} ) as payload`));
            assert.deepEqual(params, scope.params);
            return { rows: [{ count, bytes: String(bytes) }] };
          }
          assert.deepEqual(calls, ["payload budget"]);
          calls.push("column budget");
          const scope = dialect.sqlToQuery(sql`from ${responses} where ${filters} limit ${10_000}`);
          assert.ok(normalized.includes(`${scope.sql} ) as matched`));
          assert.deepEqual(params, scope.params);
          // Check the SQL contract before modeling its result from the fixtures.
          assert.match(normalized, /select count\(distinct \(block->>'id', block->>'label'\)\)::int as columns from /);
          const snapshot = dialect.sqlToQuery(sql`select ${responses.schemaSnapshot} as snapshot`).sql;
          assert.ok(normalized.includes(`${snapshot} ${scope.sql}`));
          const fields = [
            "cross join lateral jsonb_array_elements(coalesce(",
            "matched.snapshot->'blocks', jsonb_build_array(matched.snapshot->'question')",
            ")) as fields(block)",
            "where block->>'type' not in ('heading', 'description')",
          ].join(" ");
          assert.ok(normalized.trimEnd().endsWith(fields));
          return { rows: [{ columns: historicalColumns }] };
        },
        select() {
          calls.push("fetch records");
          let fetchPredicate;
          return {
            from(table) {
              assert.equal(table, responses);
              return this;
            },
            where(predicate) {
              fetchPredicate = dialect.sqlToQuery(predicate);
              return this;
            },
            orderBy() { return this; },
            limit(cap) {
              assert.deepEqual(fetchPredicate, expectedPredicate);
              assert.equal(cap, 10_000);
              return records;
            },
          };
        },
      });
    },
  };
  return { db, calls, historicalColumns };
}

test("export rejects over-budget results before fetching response records", async () => {
  for (const fixture of [
    { count: 1_000, bytes: 100_000, columns: 500, probes: ["payload budget", "column budget"] },
    { count: 1_000, bytes: 8 * 1024 * 1024, columns: 1, probes: ["payload budget", "column budget"] },
    { count: 1_000, bytes: 9 * 1024 * 1024, columns: 1, probes: ["payload budget"] },
  ]) {
    const { db, calls } = exportFixture(fixture);
    await assert.rejects(exportResponses(db, filters), { status: 400, message: /Narrow/ });
    assert.deepEqual(calls, fixture.probes);
  }
});

test("export rejects more than 10,000 matches before inspecting historical columns", async () => {
  const { db, calls } = exportFixture({ count: 10_001, bytes: 10_001 * 100 });
  await assert.rejects(exportResponses(db, filters), {
    status: 400,
    message: "Narrow the date range to export at most 10,000 responses.",
  });
  assert.deepEqual(calls, ["payload budget"]);
});

test("opt-in answer status columns count toward the export size limits", async () => {
  for (const fixture of [
    { count: 1_000, bytes: 100_000, columns: 250 },
    { count: 100, bytes: 5 * 1024 * 1024, columns: 1 },
  ]) {
    const { db, calls } = exportFixture(fixture);
    await assert.rejects(exportResponses(db, filters, undefined, true), { status: 400, code: "EXPORT_SIZE" });
    assert.deepEqual(calls, ["payload budget", "column budget"]);
  }
});

test("export streams historical columns and spreadsheet-safe answers within budget", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  const question = { id, type: "short_text", label: "Old label", required: false };
  const heading = { id: "00000000-0000-4000-8000-000000000003", type: "heading", text: "Section" };
  const description = { id: "00000000-0000-4000-8000-000000000004", type: "description", text: "Details" };
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const records = [
    { id: "new", formId, createdAt, schemaSnapshot: { title: "Form", blocks: [heading, { ...question, label: "New label" }, description] }, answers: { [id]: "Current" } },
    { id: "old", formId, createdAt, schemaSnapshot: { title: "Form", question }, answers: { [id]: '+1 "quoted"' } },
    { id: "older", formId, createdAt, schemaSnapshot: { title: "Form", question }, answers: { [id]: "Earlier" } },
  ];
  const { db, calls, historicalColumns } = exportFixture({ count: records.length, bytes: 1_000, records });
  const { body } = await exportResponses(db, filters);
  assert.deepEqual(calls, ["payload budget", "column budget", "fetch records"]);
  const bytes = new Uint8Array(await new Response(body).arrayBuffer());
  assert.deepEqual(bytes.subarray(0, 3), Uint8Array.of(0xef, 0xbb, 0xbf));
  const csv = new TextDecoder().decode(bytes);
  const [header] = csv.split("\r\n");
  assert.equal(header.split(",").slice(3).length, historicalColumns);
  assert.equal(csv, [
    `"Response ID","Submitted (UTC)","Form title","New label [${id}]","Old label [${id}]"`,
    `"new","${createdAt.toISOString()}","Form","Current",""`,
    `"old","${createdAt.toISOString()}","Form","","'+1 ""quoted"""`,
    `"older","${createdAt.toISOString()}","Form","","Earlier"`,
    "",
  ].join("\r\n"));
});

test("readable headings preserve duplicate and historical answers and escape spreadsheet cells", async () => {
  const field = (number, label) => ({
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    type: "short_text",
    label,
    required: false,
  });
  const firstName = field(1, "Name");
  const secondName = field(2, "Name");
  const arrival = field(3, "Arrival");
  const numbered = field(4, "Name (1)");
  const metadata = field(5, "Response ID");
  const quoted = field(6, '=He said "hi", then left');
  const escapedTwin = field(7, "'" + quoted.label);
  const renamed = { ...firstName, label: "Guest name" };
  const current = [secondName, firstName, arrival, numbered, metadata, quoted, escapedTwin];
  const historical = [renamed, secondName, arrival];
  const record = (id, blocks, values) => ({
    id, formId, createdAt: new Date("2026-01-01T00:00:00.000Z"),
    schemaSnapshot: { title: "Guest list", blocks },
    answers: Object.fromEntries(blocks.map((block, index) => [block.id, values[index]])),
  });
  const records = [
    record("new", current, ["Sam", "Pat", "Noon", "One", "Metadata answer", '+1 "quoted"', "Twin"]),
    record("old", historical, ["Alex", "Jo", "Evening"]),
  ];
  async function exportFixtureRows(rows, headings) {
    const { db } = exportFixture({ count: rows.length, bytes: 2_000, records: rows });
    const { body } = await exportResponses(db, filters, undefined, false, headings);
    return (await new Response(body).text()).trimEnd().split("\r\n");
  }
  const [header, latest, previous] = await exportFixtureRows(records, "readable");
  const metadataHeader = '"Response ID","Submitted (UTC)","Form title"';
  const escaped = `"'=He said ""hi"", then left`;
  assert.equal(header, `${metadataHeader},"Name (3)","Name (2)","Arrival","Name (1)","Response ID (1)",${escaped} (1)",${escaped} (2)","Guest name"`);
  assert.equal(latest, `"new","2026-01-01T00:00:00.000Z","Guest list","Sam","Pat","Noon","One","Metadata answer","'+1 ""quoted""","Twin",""`);
  assert.equal(previous, `"old","2026-01-01T00:00:00.000Z","Guest list","Jo","","Evening","","","","","Alex"`);
  const [reordered] = await exportFixtureRows([...records].reverse(), "readable");
  assert.equal(reordered, `${metadataHeader},"Guest name","Name (3)","Arrival","Name (2)","Name (1)","Response ID (1)",${escaped} (1)",${escaped} (2)"`);
});

test("readable headings stay unique when status columns are included", async () => {
  const first = { id: "00000000-0000-4000-8000-000000000010", type: "short_text", label: "Arrival", required: false };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000011", label: "Arrival status" };
  const records = [{
    id: "response", formId, createdAt: new Date("2026-01-01T00:00:00.000Z"),
    schemaSnapshot: { title: "Guest list", blocks: [first, second] },
    answers: { [first.id]: "Noon", [second.id]: "" },
  }];
  const { db } = exportFixture({ count: 1, bytes: 1_000, records });
  const { body } = await exportResponses(db, filters, undefined, true, "readable");
  assert.equal(await new Response(body).text(), [
    '"Response ID","Submitted (UTC)","Form title","Arrival","Arrival status (1)","Arrival status","Arrival status status"',
    '"response","2026-01-01T00:00:00.000Z","Guest list","Noon","Answered","","Visible unanswered"',
    "",
  ].join("\r\n"));
});

test("opt-in CSV distinguishes hidden, visible unanswered, absent and indeterminate answers", async () => {
  const attending = { id: "00000000-0000-4000-8000-000000000010", type: "single_choice", label: "Attending?", required: false, options: ["Yes", "No"] };
  const meal = { id: "00000000-0000-4000-8000-000000000011", type: "short_text", label: "Meal preference", required: false, followUp: { controllerId: attending.id, equals: "Yes" } };
  const current = parseSchema({ title: "Form", blocks: [attending, meal] });
  const legacy = parseSchema({ title: "Form", question: attending });
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const rows = [
    ["hidden", current, parseAnswers({ [attending.id]: "No" }, current), "No", "", "Answered", "Hidden"],
    ["visible", current, parseAnswers({ [attending.id]: "Yes" }, current), "Yes", "", "Answered", "Visible unanswered"],
    ["older", legacy, parseAnswers({ [attending.id]: "Yes" }, legacy), "Yes", "", "Answered", "Absent from version"],
    ["missing context", current, {}, "", "", "Visible unanswered", "Indeterminate"],
    ["invalid context", current, { [attending.id]: "Maybe" }, "Maybe", "", "Indeterminate", "Indeterminate"],
    ["contradiction", current, { [attending.id]: "No", [meal.id]: "Vegetarian" }, "No", "Vegetarian", "Answered", "Indeterminate"],
    ["skipped controller", current, parseAnswers({}, current), "", "", "Visible unanswered", "Hidden"],
    ["answered", current, parseAnswers({ [attending.id]: "Yes", [meal.id]: "=Vegetarian" }, current), "Yes", "'=Vegetarian", "Answered", "Answered"],
  ];
  const records = rows.map(([id, schemaSnapshot, answers]) => ({ id, formId, createdAt, schemaSnapshot, answers }));
  const heading = `Attending? [${attending.id}]`;
  const mealHeading = `Meal preference [${meal.id}]`;
  const metadata = ["Response ID", "Submitted (UTC)", "Form title"];
  const line = cells => cells.map(cell => `"${cell}"`).join(",") + "\r\n";

  for (const withStatus of [false, true]) {
    const { db } = exportFixture({ count: records.length, bytes: 3_000, records });
    const { body } = await exportResponses(db, filters, undefined, withStatus);
    const headings = withStatus ? [heading, heading + " status", mealHeading, mealHeading + " status"] : [heading, mealHeading];
    const expected = "\ufeff" + line([...metadata, ...headings]) + rows.map(([id, , , choice, value, choiceStatus, status]) => line([
      id, createdAt.toISOString(), "Form",
      ...(withStatus ? [choice, choiceStatus, value, status] : [choice, value]),
    ])).join("");
    assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()), new TextEncoder().encode(expected));
  }
});
