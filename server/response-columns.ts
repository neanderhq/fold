import { sql } from "drizzle-orm";
import { blocksOf, isContent, type FormBlock, type FormSchema } from "../lib/form-schema";
import type { ResponseColumn } from "../lib/form-types";
import type { getDb } from "./db";
import { responses } from "./schema";

const column = ({ id, label, type, options = [], max }: FormBlock): ResponseColumn => ({ id, label, type, options, ...(type === "rating" ? { max: max ?? 5 } : {}) });

/** One column per question. A renamed question keeps its column under its present name; deleted ones follow at the end. */
export async function responseColumns(db: Pick<ReturnType<typeof getDb>, "execute">, formId: string, current: FormSchema): Promise<ResponseColumn[]> {
  const { rows } = await db.execute<{ block: FormBlock; options: string[] | null }>(sql`
    with asked as (
      select block, position, ${responses.createdAt} as sent
      from ${responses} cross join lateral jsonb_array_elements(coalesce(
        ${responses.schemaSnapshot}->'blocks', jsonb_build_array(${responses.schemaSnapshot}->'question')
      )) with ordinality as fields(block, position)
      where ${responses.formId} = ${formId} and block->>'type' not in ('heading', 'description')
    ), latest as (
      select distinct on (block->>'id') block, position from asked order by block->>'id', sent desc
    )
    select block, (
      select jsonb_agg(distinct option) from asked cross join lateral jsonb_array_elements(
        case when jsonb_typeof(asked.block->'options') = 'array' then asked.block->'options' else '[]'::jsonb end) as choices(option)
      where asked.block->>'id' = latest.block->>'id'
    ) as options
    from latest order by position
  `);
  const past = new Map(rows.map(({ block, options }) => [block.id, { ...block, past: options ?? [] }]));
  const columns = blocksOf(current).filter(block => !isContent(block)).map(block => {
    const earlier = past.get(block.id)?.past ?? [];
    past.delete(block.id);
    // Options that were removed later can still be found.
    return column({ ...block, options: [...new Set([...(block.options ?? []), ...earlier])] });
  });
  return [...columns, ...[...past.values()].map(({ past: earlier, ...block }) => column({ ...block, options: [...new Set([...(block.options ?? []), ...earlier])] }))];
}
