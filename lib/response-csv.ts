import { answerText, blocksOf, isContent, savedAnswerStatus } from "./form-schema";
import type { SavedResponse } from "./form-types";

export function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function* responseCsvRows(records: SavedResponse[], includeAnswerStatus = false) {
  const columns = new Map<string, { id: string; label: string }>();
  for (const record of records) for (const block of blocksOf(record.schemaSnapshot).filter((item) => !isContent(item))) columns.set(`${block.id}\u0000${block.label}`, { id: block.id, label: block.label });
  const fields = [...columns];
  const line = (cells: string[]) => cells.map(csvCell).join(",") + "\r\n";
  const headings = fields.flatMap(([, field]) => {
    const heading = `${field.label} [${field.id}]`;
    return includeAnswerStatus ? [heading, heading + " status"] : [heading];
  });
  yield "\ufeff" + line(["Response ID", "Submitted (UTC)", "Form title", ...headings]);
  for (const record of records) {
    const blocks = blocksOf(record.schemaSnapshot);
    const present = new Map(blocks.map((block, index) => [`${block.id}\u0000${block.label}`, index]));
    const cells = fields.flatMap(([key, field]) => {
      const index = present.get(key);
      const value = index === undefined ? "" : answerText(record.answers[field.id]);
      if (!includeAnswerStatus) return [value];
      const status = index === undefined || isContent(blocks[index])
        ? "Absent from version"
        : savedAnswerStatus(blocks, index, record.answers);
      return [value, status];
    });
    yield line([record.id, record.createdAt, record.schemaSnapshot.title, ...cells]);
  }
}

export function responseCsv(records: SavedResponse[]) {
  return [...responseCsvRows(records)].join("");
}
