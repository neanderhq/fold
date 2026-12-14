import { sql, type SQL } from "drizzle-orm";
import { formatQuestionSummaries, type SummaryCount } from "@/lib/response-summary";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxGroups = 5_000;

export async function responseSummaries(db: ReturnType<typeof getDb>, filters: SQL | undefined) {
  // Each answer contributes once to its question total and once per selected option.
  const { rows } = await db.execute<SummaryCount>(sql`
    with question_answers as (
      select jsonb_build_object(
        'id', block->>'id', 'label', block->>'label', 'type', block->>'type',
        'options', block->'options', 'max', block->'max'
      ) as question, ${responses.answers}->(block->>'id') as answer, position
      from ${responses}
      cross join lateral jsonb_array_elements(coalesce(
        ${responses.schemaSnapshot}->'blocks', jsonb_build_array(${responses.schemaSnapshot}->'question')
      )) with ordinality as fields(block, position)
      where ${filters} and block->>'type' in ('rating', 'single_choice', 'multi_choice', 'dropdown')
    ), counts as (
      select question, option_label, min(position) as position, count(*)::int as count,
        (count(*) filter (where option_label is null
          and answer not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)))::int as answered,
        avg(case when option_label is null and question->>'type' = 'rating'
          and jsonb_typeof(answer) in ('number', 'string')
          then nullif(answer #>> '{}', '')::numeric end)::float8 as average
      from question_answers
      cross join lateral (
        select null::text as option_label
        union all
        select value
        from jsonb_array_elements_text(case when jsonb_typeof(answer) = 'array'
          then answer else jsonb_build_array(answer) end) as selections(value)
        where case when question->>'type' = 'rating' then
          case when value ~ '^(10|[1-9])$' then value::int <= coalesce((question->>'max')::int, 5) else false end
          else (question->'options') ? value
        end
      ) as labels
      group by question, option_label
      limit ${maxGroups + 1}
    )
    select question, count(*)::int as groups,
      max(count) filter (where option_label is null) as responses,
      max(answered) filter (where option_label is null) as answered,
      max(average) as average,
      jsonb_object_agg(option_label, count) filter (where option_label is not null) as option_counts
    from counts
    group by question
    order by min(position), question
  `);
  if (rows.reduce((total, row) => total + row.groups, 0) > maxGroups) {
    throw new HttpError(400, "This summary is too large. Narrow the date range or search filter.", "SUMMARY_SIZE");
  }
  return formatQuestionSummaries(rows);
}
