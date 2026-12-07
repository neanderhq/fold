import assert from "node:assert/strict";
import test from "node:test";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { exportResponses } from "../server/response-export.ts";
import { responses } from "../server/schema.ts";

const formId = "00000000-0000-4000-8000-000000000001";
const filters = eq(responses.formId, formId);
const dialect = new PgDialect();

function exportFixture({ count, bytes, columns, records = [] }) {
  const calls = [];
  const db = {
    transaction(run, config) {
      assert.deepEqual(config, { isolationLevel: "repeatable read", accessMode: "read only" });
      return run({
        async execute(query) {
          const { sql, params } = dialect.sqlToQuery(query);
          assert.ok(params.includes(formId));
          if (calls.length === 0) {
            calls.push("payload budget");
            assert.match(sql, /octet_length/);
            assert.match(sql, /limit \$\d+/);
            assert.ok(params.includes(10_001));
            return { rows: [{ count, bytes: String(bytes) }] };
          }
          assert.deepEqual(calls, ["payload budget"]);
          calls.push("column budget");
          assert.match(sql, /count\(distinct \(block->>'id', block->>'label'\)\)/);
          assert.match(sql, /limit \$\d+/);
          return { rows: [{ columns }] };
        },
        select() {
          calls.push("fetch records");
          return {
            from() { return this; },
            where() { return this; },
            orderBy() { return this; },
            limit(cap) {
              assert.equal(cap, 10_000);
              return records;
            },
          };
        },
      });
    },
  };
  return { db, calls };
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

test("export streams historical columns and spreadsheet-safe answers within budget", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  const question = { id, type: "short_text", label: "Old label", required: false };
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const records = [
    { id: "new", formId, createdAt, schemaSnapshot: { title: "Form", blocks: [{ ...question, label: "New label" }] }, answers: { [id]: "Current" } },
    { id: "old", formId, createdAt, schemaSnapshot: { title: "Form", question }, answers: { [id]: '+1 "quoted"' } },
  ];
  const { db, calls } = exportFixture({ count: 2, bytes: 400, columns: 2, records });
  const body = await exportResponses(db, filters);
  assert.deepEqual(calls, ["payload budget", "column budget", "fetch records"]);
  const csv = await new Response(body).text();
  assert.equal(csv, [
    `"Response ID","Submitted (UTC)","Form title","New label [${id}]","Old label [${id}]"`,
    `"new","${createdAt.toISOString()}","Form","Current",""`,
    `"old","${createdAt.toISOString()}","Form","","'+1 ""quoted"""`,
    "",
  ].join("\r\n"));
});
