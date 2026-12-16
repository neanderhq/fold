import { sql, type SQL } from "drizzle-orm";
import { formatQuestionSummary, type SummaryCount } from "@/lib/response-summary";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxResponses = 10_000;
const maxQuestionAnswers = 10_000;
const maxGroups = 5_000;
const maxSummaryBytes = 2 * 1024 * 1024;
const statementTimeout = "5s";

type SummaryRow = (SummaryCount | { question: null }) & { too_large: boolean };

class SummarySizeError extends HttpError {
  constructor() {
    super(400, "This summary is too large. Narrow the date range or search filter.", "SUMMARY_SIZE");
  }
}

export async function responseSummaries(db: ReturnType<typeof getDb>, filters: SQL | undefined) {
  const query = sql`
    with matched_responses as materialized (
      select ${responses.schemaSnapshot} as snapshot, ${responses.answers} as answers
      from ${responses}
      where ${filters}
      limit ${maxResponses + 1}
    ), response_volume as (
      select count(*) <= ${maxResponses} as fits from matched_responses
    ), question_answers as materialized (
      select jsonb_build_object(
        'id', block->>'id', 'label', block->>'label', 'type', block->>'type',
        'options', block->'options', 'max', block->'max'
      ) as question, answers->(block->>'id') as answer, position
      from matched_responses
      cross join lateral jsonb_array_elements(coalesce(
        snapshot->'blocks', jsonb_build_array(snapshot->'question')
      )) with ordinality as fields(block, position)
      where (select fits from response_volume)
        and block->>'type' in ('rating', 'single_choice', 'multi_choice', 'dropdown')
      limit ${maxQuestionAnswers + 1}
    ), question_volume as (
      select count(*) <= ${maxQuestionAnswers} as fits from question_answers
    ), question_totals as materialized (
      select question, min(position) as position, count(*)::int as responses,
        (count(*) filter (where answer not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)))::int as answered,
        avg(case when question->>'type' = 'rating' and jsonb_typeof(answer) in ('number', 'string')
          then nullif(answer #>> '{}', '')::numeric end)::float8 as average,
        case when question->>'type' = 'rating' then coalesce((question->>'max')::int, 5)
          else coalesce(jsonb_array_length(nullif(question->'options', 'null'::jsonb)), 0)
        end as option_slots
      from question_answers
      where (select fits from question_volume)
      group by question
    ), budget as (
      select not (select fits from response_volume)
        or not (select fits from question_volume)
        or coalesce(sum(1 + option_slots), 0) > ${maxGroups}
        -- Allow for the escaped JSON key, repeated labels, counts and JSON structure.
        or coalesce(sum(octet_length(to_jsonb(question::text)::text)
          + octet_length((question->'label')::text)
          + coalesce(octet_length((question->'options')::text), 0)
          + option_slots * 40 + 160), 0) > ${maxSummaryBytes} as too_large
      from question_totals
    ), eligible_answers as materialized (
      -- Check the total number of defined options before expanding selected values.
      select question, answer from question_answers where not (select too_large from budget)
    ), option_totals as (
      select question, value, count(*)::int as count
      from eligible_answers
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(answer) = 'array'
        then answer else jsonb_build_array(answer) end) as selections(value)
      where case when question->>'type' = 'rating' then
        case when value ~ '^(10|[1-9])$' then value::int <= coalesce((question->>'max')::int, 5) else false end
        else (question->'options') ? value
      end
      group by question, value
    ), option_counts as (
      select question, jsonb_object_agg(value, count) as counts
      from option_totals
      group by question
    )
    select budget.too_large, totals.question, totals.responses, totals.answered, totals.average,
      option_counts.counts as option_counts
    from budget
    left join question_totals as totals on not budget.too_large
    left join option_counts using (question)
    order by totals.position, totals.question
  `;

  try {
    const { rows } = await db.transaction(async tx => {
      await tx.execute(sql`select set_config('statement_timeout', ${statementTimeout}, true)`);
      return tx.execute<SummaryRow>(query);
    }, { accessMode: "read only" });
    if (rows[0]?.too_large) throw new SummarySizeError();
    return rows.flatMap(row => row.question === null ? [] : [formatQuestionSummary(row)]);
  } catch (cause) {
    const error = cause instanceof Error ? cause.cause ?? cause : cause;
    if (error instanceof Error && "code" in error && error.code === "57014") throw new SummarySizeError();
    throw cause;
  }
}
