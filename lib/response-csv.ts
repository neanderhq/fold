import { answerText, blocksOf, isContent } from "./form-schema";
import type { SavedResponse } from "./form-types";

export function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function* responseCsvRows(records: SavedResponse[]) {
  const columns = new Map<string, { id: string; label: string }>();
  for (const record of records) for (const block of blocksOf(record.schemaSnapshot).filter((item) => !isContent(item))) columns.set(`${block.id}\u0000${block.label}`, { id: block.id, label: block.label });
  const fields = [...columns];
  const line = (cells: string[]) => cells.map(csvCell).join(",") + "\r\n";
  yield "\ufeff" + line(["Response ID", "Submitted (UTC)", "Form title", ...fields.map(([, field]) => `${field.label} [${field.id}]`)]);
  for (const record of records) {
    const present = new Set(blocksOf(record.schemaSnapshot).map((block) => `${block.id}\u0000${block.label}`));
    yield line([record.id, record.createdAt, record.schemaSnapshot.title, ...fields.map(([key, field]) => present.has(key) ? answerText(record.answers[field.id]) : "")]);
  }
}

export function responseCsv(records: SavedResponse[]) {
  return [...responseCsvRows(records)].join("");
}
