import { answerText, blocksOf, isContent, savedAnswerStatus } from "./form-schema";
import type { SavedResponse } from "./form-types";

export type CsvHeadings = "full-id" | "readable";

const metadataHeadings = ["Response ID", "Submitted (UTC)", "Form title"];

export function csvCell(value: string) {
  const safe = /^[\s\u0000-\u001f]*[=+@-]/u.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function readableHeadings(columns: Map<string, { label: string }>, includeAnswerStatus: boolean) {
  // Compare the escaped headings so a safety prefix cannot introduce a duplicate.
  const headingKey = (label: string) => csvCell(label).toLowerCase();
  const counts = new Map(metadataHeadings.map(label => [headingKey(label), 1]));
  for (const { label } of columns.values()) {
    const key = headingKey(label);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const used = new Set(counts.keys());
  const nextNumbers = new Map<string, number>();
  function uniqueHeading(label: string) {
    const base = headingKey(label);
    let heading = label;
    if (used.has(base)) {
      let number = nextNumbers.get(base) ?? 1;
      do {
        heading = `${label} (${number++})`;
      } while (used.has(headingKey(heading)));
      nextNumbers.set(base, number);
    }
    used.add(headingKey(heading));
    return heading;
  }
  // Assign suffixes by question identity and saved wording, independently of row order.
  const answers = new Map([...columns.keys()].sort().map(key => {
    const label = columns.get(key)!.label;
    const heading = counts.get(headingKey(label)) === 1 ? label : uniqueHeading(label);
    return [key, heading];
  }));
  // Reserve answer headings first so a generated status cannot take a question's label.
  const statuses = new Map<string, string>();
  if (includeAnswerStatus) {
    for (const [key, heading] of answers) statuses.set(key, uniqueHeading(heading + " status"));
  }
  return { answers, statuses };
}

export function* responseCsvRows(records: SavedResponse[], includeAnswerStatus = false, headings: CsvHeadings = "full-id") {
  const columns = new Map<string, { id: string; label: string }>();
  for (const record of records) for (const block of blocksOf(record.schemaSnapshot).filter((item) => !isContent(item))) columns.set(`${block.id}\u0000${block.label}`, { id: block.id, label: block.label });
  const fields = [...columns];
  const readable = headings === "readable" ? readableHeadings(columns, includeAnswerStatus) : undefined;
  const line = (cells: string[]) => cells.map(csvCell).join(",") + "\r\n";
  const fieldHeadings = fields.flatMap(([key, field]) => {
    const heading = readable?.answers.get(key) ?? `${field.label} [${field.id}]`;
    if (!includeAnswerStatus) return [heading];
    return [heading, readable?.statuses.get(key) ?? heading + " status"];
  });
  yield "\ufeff" + line([...metadataHeadings, ...fieldHeadings]);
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

export function responseCsv(records: SavedResponse[], headings?: CsvHeadings) {
  return [...responseCsvRows(records, false, headings)].join("");
}
