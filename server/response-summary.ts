import { sql, type SQL } from "drizzle-orm";
import { formatQuestionSummaries, type SummaryCount } from "@/lib/response-summary";
import type { getDb } from "./db";
import { HttpError } from "./http";
import { responses } from "./schema";

const maxResponses = 10_000;
const maxQuestionAnswers = 10_000;
const maxGroups = 5_000;
const maxRenderedOptions = 10_000;
const maxRenderedBytes = 2 * 1024 * 1024;
const statementTimeout = "5s";
const sizeError = "This summary is too large. Narrow the date range or search filter.";

type SummaryRow = (SummaryCount | { question: null }) & { too_large: boolean };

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
    ), answer_volume as (
      select count(*) <= ${maxQuestionAnswers} as fits from question_answers
    ), counts as (
      -- Each answer contributes once to its question total and once per selected option.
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
      where (select fits from answer_volume)
      group by question, option_label
      limit ${maxGroups + 1}
    ), summaries as (
      select question, count(*)::int as groups, min(position) as position,
        max(count) filter (where option_label is null) as responses,
        max(answered) filter (where option_label is null) as answered,
        max(average) as average,
        jsonb_object_agg(option_label, count) filter (where option_label is not null) as option_counts,
        case when question->>'type' = 'rating' then coalesce((question->>'max')::int, 5)
          when jsonb_typeof(question->'options') = 'array' then jsonb_array_length(question->'options')
          else 0 end as rendered_options
      from counts
      group by question
    ), budget as (
      select not (select fits from response_volume)
        or not (select fits from answer_volume)
        or coalesce(sum(groups), 0) > ${maxGroups}
        or coalesce(sum(rendered_options), 0) > ${maxRenderedOptions}
        -- Include the escaped JSON key, the repeated labels, and per-entry JSON overhead.
        or coalesce(sum(octet_length(to_jsonb(question::text)::text)
          + octet_length((question->'label')::text)
          + coalesce(octet_length((question->'options')::text), 0)
          + rendered_options * 40 + 160), 0) > ${maxRenderedBytes} as too_large
      from summaries
    )
    select budget.too_large, question, groups, responses, answered, average, option_counts
    from budget left join summaries on not budget.too_large
    order by position, question
  `;

  try {
    const { rows } = await db.transaction(async tx => {
      await tx.execute(sql`select set_config('statement_timeout', ${statementTimeout}, true)`);
      return tx.execute<SummaryRow>(query);
    }, { accessMode: "read only" });
    if (rows[0]?.too_large) throw new HttpError(400, sizeError, "SUMMARY_SIZE");
    return formatQuestionSummaries(rows.filter(row => row.question !== null));
  } catch (cause) {
    const error = cause instanceof Error ? cause.cause ?? cause : cause;
    if (error instanceof Error && "code" in error && error.code === "57014") {
      throw new HttpError(400, sizeError, "SUMMARY_SIZE");
    }
    throw cause;
  }
}
