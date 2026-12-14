import assert from "node:assert/strict";
import test from "node:test";
import { require as requireTsx } from "tsx/cjs/api";

const { eq } = requireTsx("drizzle-orm", import.meta.url);
const { PgDialect } = requireTsx("drizzle-orm/pg-core", import.meta.url);
const { listResponses } = requireTsx("../server/response-list.ts", import.meta.url);
const { responses } = requireTsx("../server/schema.ts", import.meta.url);

test("response lists reject an oversized selection before fetching records", async () => {
  const dialect = new PgDialect();
  const formId = "00000000-0000-4000-8000-000000000001";
  for (const [page, limit, offset] of [[undefined, 1000, 0], [2, 20, 20]]) {
    const db = {
      transaction(run, config) {
        assert.deepEqual(config, { isolationLevel: "repeatable read", accessMode: "read only" });
        return run({
          async execute(query) {
            const { sql, params } = dialect.sqlToQuery(query);
            assert.match(sql, /select coalesce\(sum\(candidate\.bytes\), 0\)/);
            assert.match(sql, /octet_length\("responses"\."schema_snapshot"::text\).*octet_length\("responses"\."answers"::text\)/);
            assert.match(sql, /from "responses" where "responses"\."form_id" = \$1/);
            assert.match(sql, /order by "responses"\."created_at" desc, "responses"\."id" desc limit \$2 offset \$3/);
            assert.deepEqual(params, [formId, limit, offset]);
            return { rows: [{ bytes: String(16 * 1024 * 1024 + 1) }] };
          },
          select() { assert.fail("Oversized lists must not fetch full records"); },
        });
      },
    };
    await assert.rejects(listResponses(db, eq(responses.formId, formId), page), {
      status: 400,
      code: "RESPONSE_LIST_SIZE",
    });
  }
});
