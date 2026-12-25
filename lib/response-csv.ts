import { answerText, blocksOf, isContent } from "./form-schema";
import type { SavedResponse } from "./form-types";

export type CsvHeadings = "full-id" | "readable";

const metadataHeadings = ["Response ID", "Submitted (UTC)", "Form title"];

export function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function readableHeadings(columns: Map<string, { label: string }>) {
  // Compare the escaped headings so a safety prefix cannot introduce a duplicate.
  const headingKey = (label: string) => csvCell(label).toLowerCase();
  const counts = new Map(metadataHeadings.map(label => [headingKey(label), 1]));
  for (const { label } of columns.values()) {
    const key = headingKey(label);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const used = new Set(counts.keys());
  const nextNumbers = new Map<string, number>();
  const headings = new Map<string, string>();
  // Assign suffixes by question identity and saved wording, independently of row order.
  for (const key of [...columns.keys()].sort()) {
    const label = columns.get(key)!.label;
    const base = headingKey(label);
    let heading = label;
    if (counts.get(base)! > 1) {
      let number = nextNumbers.get(base) ?? 1;
      do {
        heading = `${label} (${number++})`;
      } while (used.has(headingKey(heading)));
      used.add(headingKey(heading));
      nextNumbers.set(base, number);
    }
    headings.set(key, heading);
  }
  return headings;
}

export function* responseCsvRows(records: SavedResponse[], headings: CsvHeadings = "full-id") {
  const columns = new Map<string, { id: string; label: string }>();
  for (const record of records) for (const block of blocksOf(record.schemaSnapshot).filter((item) => !isContent(item))) columns.set(`${block.id}\u0000${block.label}`, { id: block.id, label: block.label });
  const fields = [...columns];
  const readable = headings === "readable" ? readableHeadings(columns) : undefined;
  const line = (cells: string[]) => cells.map(csvCell).join(",") + "\r\n";
  yield "\ufeff" + line([...metadataHeadings, ...fields.map(([key, field]) => readable?.get(key) ?? `${field.label} [${field.id}]`)]);
  for (const record of records) {
    const present = new Set(blocksOf(record.schemaSnapshot).map((block) => `${block.id}\u0000${block.label}`));
    yield line([record.id, record.createdAt, record.schemaSnapshot.title, ...fields.map(([key, field]) => present.has(key) ? answerText(record.answers[field.id]) : "")]);
  }
}

export function responseCsv(records: SavedResponse[], headings?: CsvHeadings) {
  return [...responseCsvRows(records, headings)].join("");
}
